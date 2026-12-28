import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import path from "path";

// Mocked storage + DB: no real files ever reach production storage.
const dbState = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  nextId: 42,
}));

vi.mock("@workspace/db", () => ({
  db: {
    insert: () => ({
      values: (value: Record<string, unknown>) => ({
        returning: async () => {
          dbState.inserted.push(value);
          return [
            {
              id: dbState.nextId,
              ownerId: value.ownerId,
              originalName: value.originalName,
              storagePath: value.storagePath,
              mimeType: value.mimeType,
              sizeBytes: value.sizeBytes,
              category: value.category,
              moderationStatus: value.moderationStatus,
              thumbnailPath: null,
              createdAt: new Date(),
            },
          ];
        },
      }),
    }),
    select: () => ({
      from: () => {
        // Thenable so `await db.select().from(table)` (feature flags)
        // resolves to no rows, while `.where(...)` chains still work.
        const rows = Promise.resolve([] as unknown[]) as Promise<unknown[]> & {
          where: () => Promise<unknown[]>;
        };
        rows.where = async () => [];
        return rows;
      },
    }),
  },
}));

vi.mock("../middleware/admin", () => ({
  requireAuth: (req: any, _res: any, next: () => void) => {
    req.currentUser = { id: 7, role: "user" };
    next();
  },
  optionalAuth: (_req: any, _res: any, next: () => void) => next(),
  requireAdmin: (_req: any, _res: any, next: () => void) => next(),
  requireSuperAdmin: (_req: any, _res: any, next: () => void) => next(),
  requirePermission: () => (_req: any, _res: any, next: () => void) => next(),
  hasPermission: () => true,
}));

const cloudinaryState = vi.hoisted(() => ({
  failWith: null as Error | null,
  lastOptions: null as Record<string, unknown> | null,
  destroyed: [] as string[],
}));

vi.mock("cloudinary", () => ({
  v2: {
    config: vi.fn(),
    url: (publicId: string) => `https://res.cloudinary.com/test/image/upload/${publicId}`,
    uploader: {
      upload_stream: (options: Record<string, unknown>, callback: (err: Error | null, res?: unknown) => void) => {
        cloudinaryState.lastOptions = options;
        return {
          end: () => {
            if (cloudinaryState.failWith) {
              callback(cloudinaryState.failWith);
            } else {
              callback(null, {
                secure_url: "https://res.cloudinary.com/test/image/upload/quillhive/post/abc.png",
                public_id: "quillhive/post/abc",
              });
            }
          },
        };
      },
      destroy: async (publicId: string) => {
        cloudinaryState.destroyed.push(publicId);
        return { result: "ok" };
      },
    },
  },
}));

import express from "express";
import { uploadRouter } from "../features/uploads/upload.routes";
import {
  attachmentsSchema,
  cloudinaryResourceType,
  isValidMediaUrl,
  resolveStorageConfig,
  uploadedFileIdFromUrl,
  validateUpload,
} from "../features/uploads/upload.logic";
import { postBodySchema } from "../features/posts/post.routes";

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("fake-png-body"),
]);

let baseUrl = "";
let server: ReturnType<typeof express.application.listen> | undefined;
const savedEnv = { ...process.env };

function setStorageEnv(env: Record<string, string | undefined>) {
  for (const key of [
    "CLOUDINARY_CLOUD_NAME",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET",
    "UPLOADS_DIR",
    "NODE_ENV",
    "RENDER",
    "RAILWAY_ENVIRONMENT_NAME",
  ]) {
    delete process.env[key];
  }
  Object.assign(process.env, env);
}

async function postUpload(form: FormData) {
  const response = await fetch(`${baseUrl}/api/upload`, { method: "POST", body: form });
  return { status: response.status, body: (await response.json().catch(() => null)) as any };
}

function fileForm(bytes: Buffer, type: string, name: string, category = "post", field = "file") {
  const form = new FormData();
  form.append(field, new Blob([new Uint8Array(bytes)], { type }), name);
  form.append("category", category);
  return form;
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/upload", uploadRouter);
  app.use("/api/file", uploadRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server!.once("listening", resolve));
  const address = server.address();
  if (typeof address === "object" && address) baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  Object.assign(process.env, savedEnv);
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
});

beforeEach(() => {
  dbState.inserted = [];
  cloudinaryState.failWith = null;
  cloudinaryState.lastOptions = null;
  cloudinaryState.destroyed = [];
});

afterEach(() => {
  setStorageEnv({});
});

describe("upload storage configuration", () => {
  it("fails loudly in production when no storage is configured, naming the vars", () => {
    const config = resolveStorageConfig({ NODE_ENV: "production" } as NodeJS.ProcessEnv);
    expect(config.kind).toBe("unconfigured");
    if (config.kind === "unconfigured") {
      expect(config.missing).toEqual([
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
      ]);
      expect(config.error).toContain("UPLOADS_DIR");
    }
  });

  it("treats partial Cloudinary config as unconfigured instead of falling back to local disk", () => {
    const config = resolveStorageConfig({
      NODE_ENV: "production",
      CLOUDINARY_CLOUD_NAME: "demo",
      UPLOADS_DIR: "/data/uploads",
    } as NodeJS.ProcessEnv);
    expect(config.kind).toBe("unconfigured");
    if (config.kind === "unconfigured") {
      expect(config.missing).toEqual(["CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]);
    }
  });

  it("uses Cloudinary when all three vars are set and local disk in development", () => {
    expect(
      resolveStorageConfig({
        CLOUDINARY_CLOUD_NAME: "demo",
        CLOUDINARY_API_KEY: "key",
        CLOUDINARY_API_SECRET: "secret",
      } as NodeJS.ProcessEnv).kind,
    ).toBe("cloudinary");
    expect(resolveStorageConfig({ NODE_ENV: "development" } as NodeJS.ProcessEnv).kind).toBe("local");
    expect(
      resolveStorageConfig({ NODE_ENV: "production", UPLOADS_DIR: "/data" } as NodeJS.ProcessEnv),
    ).toEqual({ kind: "local", uploadsDir: "/data" });
  });

  it("maps documents to raw and audio to video for Cloudinary", () => {
    expect(cloudinaryResourceType("application/pdf")).toBe("raw");
    expect(cloudinaryResourceType("audio/mpeg")).toBe("video");
    expect(cloudinaryResourceType("image/png")).toBe("image");
  });
});

describe("upload validation", () => {
  it("rejects SVG, empty files, oversize files and spoofed images", () => {
    expect(validateUpload({ mimeType: "image/svg+xml", byteLength: 10 }).ok).toBe(false);
    expect(validateUpload({ mimeType: "image/png", byteLength: 0, buffer: Buffer.alloc(0) }).ok).toBe(false);
    expect(validateUpload({ mimeType: "image/png", byteLength: 51 * 1024 * 1024 }).ok).toBe(false);
    const spoofed = validateUpload({
      mimeType: "image/png",
      byteLength: 20,
      buffer: Buffer.from("<svg onload=alert(1)>"),
    });
    expect(spoofed.ok).toBe(false);
    expect(validateUpload({ mimeType: "image/png", byteLength: PNG.byteLength, buffer: PNG }).ok).toBe(true);
    expect(validateUpload({ mimeType: "application/pdf", byteLength: 100 }).ok).toBe(true);
  });

  it("accepts uploaded-file media URLs and rejects empty/dangerous ones", () => {
    expect(isValidMediaUrl("/api/file/123")).toBe(true);
    expect(isValidMediaUrl("https://quillhive.onrender.com/api/file/123")).toBe(true);
    expect(isValidMediaUrl("https://res.cloudinary.com/demo/image/upload/x.png")).toBe(true);
    expect(isValidMediaUrl("")).toBe(false);
    expect(isValidMediaUrl("javascript:alert(1)")).toBe(false);
    expect(isValidMediaUrl("data:image/png;base64,AAAA")).toBe(false);
    expect(isValidMediaUrl("//evil.example/x.png")).toBe(false);
    expect(uploadedFileIdFromUrl("https://quillhive.onrender.com/api/file/9?w=400")).toBe(9);
  });

  it("post schema accepts a relative uploaded image and typed attachments", () => {
    const result = postBodySchema.safeParse({
      content: "hello",
      type: "post",
      imageUrl: "/api/file/42",
      attachments: [{ url: "/api/file/43", mimeType: "image/png", filename: "a.png" }],
    });
    expect(result.success).toBe(true);
    expect(
      attachmentsSchema.safeParse([{ url: "", mimeType: "image/png" }]).success,
    ).toBe(false);
    expect(
      postBodySchema.safeParse({ content: "x", type: "post", imageUrl: "not a url" }).success,
    ).toBe(false);
  });
});

describe("POST /api/upload (mocked storage)", () => {
  it("returns 503 with the missing vars and saves no record when storage is unconfigured", async () => {
    setStorageEnv({ NODE_ENV: "production" });
    const res = await postUpload(fileForm(PNG, "image/png", "a.png", "profile"));
    expect(res.status).toBe(503);
    expect(res.body.error).toContain("CLOUDINARY_CLOUD_NAME");
    expect(res.body.missing).toContain("CLOUDINARY_API_SECRET");
    expect(dbState.inserted).toHaveLength(0);
  });

  it("uploads images to Cloudinary and persists the returned URL with the owner", async () => {
    setStorageEnv({
      NODE_ENV: "production",
      CLOUDINARY_CLOUD_NAME: "demo",
      CLOUDINARY_API_KEY: "key",
      CLOUDINARY_API_SECRET: "secret",
    });
    const res = await postUpload(fileForm(PNG, "image/png", "a.png", "profile"));
    expect(res.status).toBe(201);
    expect(res.body.url).toBe("https://res.cloudinary.com/test/image/upload/quillhive/post/abc.png");
    expect(res.body.provider).toBe("cloudinary");
    expect(res.body.storagePath).toBeUndefined();
    expect(dbState.inserted).toHaveLength(1);
    expect(dbState.inserted[0]).toMatchObject({
      ownerId: 7,
      storagePath: res.body.url,
      mimeType: "image/png",
      category: "profile",
    });
  });

  it("uploads documents to Cloudinary as raw instead of 503ing on local disk", async () => {
    setStorageEnv({
      NODE_ENV: "production",
      CLOUDINARY_CLOUD_NAME: "demo",
      CLOUDINARY_API_KEY: "key",
      CLOUDINARY_API_SECRET: "secret",
    });
    const res = await postUpload(
      fileForm(Buffer.from("%PDF-1.4 fake"), "application/pdf", "doc.pdf", "general"),
    );
    expect(res.status).toBe(201);
    expect(cloudinaryState.lastOptions?.resource_type).toBe("raw");
    expect(cloudinaryState.lastOptions?.quality).toBeUndefined();
  });

  it("surfaces the real Cloudinary failure as 502 and saves no record", async () => {
    setStorageEnv({
      NODE_ENV: "production",
      CLOUDINARY_CLOUD_NAME: "demo",
      CLOUDINARY_API_KEY: "bad-key",
      CLOUDINARY_API_SECRET: "secret",
    });
    cloudinaryState.failWith = new Error("Invalid API key");
    const res = await postUpload(fileForm(PNG, "image/png", "a.png"));
    expect(res.status).toBe(502);
    expect(res.body.error).toContain("Invalid API key");
    expect(dbState.inserted).toHaveLength(0);
  });

  it("rejects the wrong multipart field name and disallowed types", async () => {
    setStorageEnv({ NODE_ENV: "development" });
    const wrongField = await postUpload(fileForm(PNG, "image/png", "a.png", "post", "image"));
    expect(wrongField.status).toBe(400);
    expect(wrongField.body.error).toContain('"file"');

    const svg = await postUpload(
      fileForm(Buffer.from("<svg/>"), "image/svg+xml", "x.svg"),
    );
    expect(svg.status).toBe(400);
    expect(dbState.inserted).toHaveLength(0);
  });

  it("stores locally in development and returns a /api/file/<id> URL", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "quillhive-uploads-"));
    try {
      setStorageEnv({ NODE_ENV: "development", UPLOADS_DIR: dir });
      const res = await postUpload(fileForm(Buffer.from("hello"), "text/plain", "hello.txt"));
      expect(res.status).toBe(201);
      expect(res.body.url).toBe("/api/file/42");
      expect(res.body.provider).toBe("local");
      const files = await readdir(dir);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/\.txt$/);
      expect(dbState.inserted[0].storagePath).toBe(path.join(dir, files[0]));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
