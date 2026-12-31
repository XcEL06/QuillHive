import { describe, expect, it } from "vitest";
import {
  finaliseUpload,
  signUpload,
  sweepExpiredUploadIntents,
  type NewFile,
  type NewIntent,
  type UploadDeps,
  type UploadIntentRow,
  type UploadStore,
  type UploadedFileRow,
} from "../features/uploads/upload.service";
import type { CloudinaryGateway } from "../features/uploads/upload.cloudinary";
import { decideMediaOwnership } from "../features/uploads/upload.ownership";
import { parseOwnCloudinaryUrl, quotaExceeded } from "../features/uploads/upload.logic";

// In-memory fakes: no real Cloudinary, no real DB, no file bytes anywhere.
class FakeStore implements UploadStore {
  intents: UploadIntentRow[] = [];
  files: UploadedFileRow[] = [];
  private nextIntentId = 1;
  private nextFileId = 100;

  async reserveIntent(intent: NewIntent, quota: { maxFiles: number; maxBytes: number; since: Date; now: Date }) {
    const finalised = this.files.filter(
      (f) => f.ownerId === intent.ownerId && f.createdAt >= quota.since,
    );
    const reserved = this.intents.filter(
      (i) =>
        i.ownerId === intent.ownerId &&
        i.status === "reserved" &&
        i.expiresAt > quota.now &&
        i.createdAt >= quota.since,
    );
    if (
      quotaExceeded({
        finalisedCount: finalised.length,
        finalisedBytes: finalised.reduce((sum, f) => sum + f.sizeBytes, 0),
        reservedCount: reserved.length,
        reservedBytes: reserved.reduce((sum, i) => sum + i.declaredSizeBytes, 0),
        newBytes: intent.declaredSizeBytes,
        maxFiles: quota.maxFiles,
        maxBytes: quota.maxBytes,
      })
    ) {
      return { ok: false as const, reason: "quota" as const };
    }
    const row: UploadIntentRow = {
      ...intent,
      id: this.nextIntentId++,
      status: "reserved",
      uploadedFileId: null,
      createdAt: quota.now,
    };
    this.intents.push(row);
    return { ok: true as const, intent: row };
  }

  async getIntentByPublicId(publicId: string) {
    return this.intents.find((i) => i.publicId === publicId) ?? null;
  }

  async getFileById(id: number) {
    return this.files.find((f) => f.id === id) ?? null;
  }

  async finaliseIntent(intent: UploadIntentRow, file: NewFile) {
    const existing = this.files.find((f) => f.publicId === intent.publicId);
    if (existing) return existing;
    const row: UploadedFileRow = { ...file, id: this.nextFileId++, createdAt: new Date() };
    this.files.push(row);
    const stored = this.intents.find((i) => i.id === intent.id)!;
    stored.status = "finalised";
    stored.uploadedFileId = row.id;
    return row;
  }

  async markIntentStatus(intentId: number, status: "rejected" | "expired") {
    const intent = this.intents.find((i) => i.id === intentId);
    if (intent && intent.status === "reserved") intent.status = status;
  }

  async listExpiredReserved(now: Date, limit: number) {
    return this.intents
      .filter((i) => i.status === "reserved" && i.expiresAt < now)
      .slice(0, limit);
  }
}

class FakeGateway implements CloudinaryGateway {
  resources = new Map<string, any>();
  destroyed: string[] = [];
  signedParams: Record<string, unknown> | null = null;

  signParams(params: Record<string, string | number | boolean>) {
    this.signedParams = params;
    return "fake-signature";
  }
  async getResource(publicId: string) {
    return this.resources.get(publicId) ?? null;
  }
  async destroy(publicId: string) {
    this.destroyed.push(publicId);
    this.resources.delete(publicId);
    return true;
  }
  privateDownloadUrl(publicId: string, format: string) {
    return `https://api.cloudinary.com/v1_1/demo/download?public_id=${publicId}&format=${format}&signature=signed`;
  }
  variantUrl(publicId: string, width: number) {
    return `https://res.cloudinary.com/demo/image/upload/w_${width}/${publicId}.png`;
  }
}

const CLOUDINARY_ENV = {
  NODE_ENV: "production",
  CLOUDINARY_CLOUD_NAME: "demo",
  CLOUDINARY_API_KEY: "key",
  CLOUDINARY_API_SECRET: "secret",
} as NodeJS.ProcessEnv;

function makeDeps(env: NodeJS.ProcessEnv = CLOUDINARY_ENV) {
  const store = new FakeStore();
  const gateway = new FakeGateway();
  const deps: UploadDeps = { store, gateway: () => gateway, env };
  return { store, gateway, deps };
}

const signInput = {
  userId: 7,
  role: "user",
  filename: "a.png",
  mimeType: "image/png",
  sizeBytes: 1234,
  category: "profile" as const,
  motionEnabled: true,
  quickPostsEnabled: true,
  galleryEnabled: true,
};

describe("signed direct upload: sign", () => {
  it("binds public_id/folder/type/allowed_formats and reserves quota", async () => {
    const { deps, store, gateway } = makeDeps();
    const result = await signUpload(deps, signInput);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.mode).toBe("cloudinary");
    expect(result.body.uploadUrl).toBe("https://api.cloudinary.com/v1_1/demo/image/upload");
    expect(String(result.body.publicId)).toMatch(/^quillhive\/profile\/[0-9a-f]{32}$/);
    const params = result.body.params as Record<string, unknown>;
    expect(params.folder).toBe("quillhive/profile");
    expect(params.allowed_formats).toBe("png");
    expect(params.type).toBe("upload");
    expect(params.overwrite).toBe(false);
    expect(params.signature).toBe("fake-signature");
    expect(gateway.signedParams).toMatchObject({ folder: "quillhive/profile", type: "upload" });
    expect(store.intents).toHaveLength(1);
    expect(store.intents[0].status).toBe("reserved");
    expect(store.intents[0].declaredSizeBytes).toBe(1234);
  });

  it("signs private categories as authenticated delivery", async () => {
    const { deps } = makeDeps();
    const support = await signUpload(deps, { ...signInput, category: "support" });
    expect(support.ok && support.body.deliveryType).toBe("authenticated");
    // Pending-review types are private too, whatever the category.
    const video = await signUpload(deps, {
      ...signInput,
      role: "admin",
      filename: "v.mp4",
      mimeType: "video/mp4",
      category: "motion",
    });
    expect(video.ok && video.body.deliveryType).toBe("authenticated");
    const doc = await signUpload(deps, {
      ...signInput,
      filename: "d.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      category: "general",
    });
    expect(doc.ok && doc.body.deliveryType).toBe("authenticated");
  });

  it("enforces validation, gates and per-category caps before signing", async () => {
    const { deps, store } = makeDeps();
    const svg = await signUpload(deps, { ...signInput, mimeType: "image/svg+xml" });
    expect(svg.ok).toBe(false);
    expect(svg.status).toBe(400);
    const oversizeProfile = await signUpload(deps, { ...signInput, sizeBytes: 6 * 1024 * 1024 });
    expect(oversizeProfile.status).toBe(413);
    const sparkOff = await signUpload(deps, {
      ...signInput,
      category: "spark",
      quickPostsEnabled: false,
    });
    expect(sparkOff.status).toBe(403);
    expect(store.intents).toHaveLength(0);
  });

  it("returns a clear 503 when storage is unconfigured, incl. UPLOADS_DIR in production", async () => {
    for (const env of [
      { NODE_ENV: "production" },
      { NODE_ENV: "production", UPLOADS_DIR: "/data/uploads" },
      { NODE_ENV: "development" },
    ] as NodeJS.ProcessEnv[]) {
      const { deps } = makeDeps(env);
      const result = await signUpload(deps, signInput);
      expect(result.status).toBe(503);
      if (!result.ok) {
        expect(result.body.code).toBe("storage_unconfigured");
        expect(result.body.missing).toContain("CLOUDINARY_API_SECRET");
      }
    }
  });

  it("allows local mode only in development with the explicit flag", async () => {
    const { deps } = makeDeps({ NODE_ENV: "development", ALLOW_LOCAL_UPLOADS: "true" } as NodeJS.ProcessEnv);
    const result = await signUpload(deps, signInput);
    expect(result.ok && result.body.mode).toBe("local");
    const prod = makeDeps({
      NODE_ENV: "production",
      ALLOW_LOCAL_UPLOADS: "true",
      UPLOADS_DIR: "/data",
    } as NodeJS.ProcessEnv);
    expect((await signUpload(prod.deps, signInput)).status).toBe(503);
  });

  it("reserves quota at sign time so parallel signs cannot exceed it", async () => {
    const env = { ...CLOUDINARY_ENV, UPLOAD_DAILY_MAX_FILES: "2", UPLOAD_DAILY_MAX_BYTES: "3000" };
    const { deps } = makeDeps(env);
    expect((await signUpload(deps, signInput)).ok).toBe(true);
    expect((await signUpload(deps, signInput)).ok).toBe(true);
    // Third sign: file-count quota already reserved, nothing finalised yet.
    const third = await signUpload(deps, signInput);
    expect(third.status).toBe(429);
    if (!third.ok) expect(third.body.code).toBe("upload_quota_exceeded");
  });
});

describe("signed direct upload: finalise", () => {
  async function signed(deps: UploadDeps, overrides = {}) {
    const result = await signUpload(deps, { ...signInput, ...overrides });
    if (!result.ok) throw new Error("sign failed");
    return String(result.body.publicId);
  }

  it("verifies via Admin API and returns the public secure_url + variants", async () => {
    const { deps, store, gateway } = makeDeps();
    const publicId = await signed(deps);
    gateway.resources.set(publicId, {
      public_id: publicId,
      format: "png",
      bytes: 1234,
      resource_type: "image",
      type: "upload",
      secure_url: `https://res.cloudinary.com/demo/image/upload/${publicId}.png`,
    });
    const result = await finaliseUpload(deps, { userId: 7, publicId });
    expect(result.status).toBe(201);
    if (!result.ok) return;
    expect(result.body.url).toBe(`https://res.cloudinary.com/demo/image/upload/${publicId}.png`);
    expect((result.body.variants as Record<number, string>)[400]).toContain("w_400");
    expect(store.files).toHaveLength(1);
    expect(store.files[0]).toMatchObject({ ownerId: 7, publicId, status: "ready" });
    expect(store.intents[0].status).toBe("finalised");
  });

  it("is idempotent: finalising twice returns the same file once", async () => {
    const { deps, store, gateway } = makeDeps();
    const publicId = await signed(deps);
    gateway.resources.set(publicId, {
      public_id: publicId, format: "png", bytes: 100, resource_type: "image",
      type: "upload", secure_url: "https://res.cloudinary.com/demo/image/upload/x.png",
    });
    const first = await finaliseUpload(deps, { userId: 7, publicId });
    const second = await finaliseUpload(deps, { userId: 7, publicId });
    expect(first.ok && second.ok).toBe(true);
    if (first.ok && second.ok) expect(second.body.id).toBe(first.body.id);
    expect(store.files).toHaveLength(1);
  });

  it("never exposes a permanent URL for private uploads", async () => {
    const { deps, store, gateway } = makeDeps();
    const publicId = await signed(deps, { category: "support" });
    gateway.resources.set(publicId, {
      public_id: publicId, format: "png", bytes: 100, resource_type: "image",
      type: "authenticated",
      secure_url: `https://res.cloudinary.com/demo/image/authenticated/${publicId}.png`,
    });
    const result = await finaliseUpload(deps, { userId: 7, publicId });
    expect(result.status).toBe(201);
    if (!result.ok) return;
    expect(result.body.url).toMatch(/^\/api\/file\/\d+$/);
    expect(JSON.stringify(result.body)).not.toContain("res.cloudinary.com");
    expect(store.files[0].storagePath).not.toContain("https://");
    expect(store.files[0].deliveryType).toBe("authenticated");
  });

  it("quarantines pending-review types as private until approved", async () => {
    const { deps, store, gateway } = makeDeps();
    const publicId = await signed(deps, {
      filename: "a.mp3", mimeType: "audio/mpeg", category: "general", sizeBytes: 5000,
    });
    gateway.resources.set(publicId, {
      public_id: publicId, format: "mp3", bytes: 5000, resource_type: "video",
      type: "authenticated", secure_url: "https://res.cloudinary.com/demo/video/authenticated/x.mp3",
    });
    const result = await finaliseUpload(deps, { userId: 7, publicId });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.body.moderationStatus).toBe("pending_review");
    expect(result.body.url).toMatch(/^\/api\/file\/\d+$/);
    expect(store.files[0].moderationStatus).toBe("pending_review");
  });

  it("destroys and rejects oversize / wrong-format / wrong-type objects", async () => {
    const cases = [
      { bytes: 999_999, format: "png", resource_type: "image", type: "upload" }, // > declared
      { bytes: 100, format: "gif", resource_type: "image", type: "upload" }, // wrong format
      { bytes: 100, format: "png", resource_type: "image", type: "authenticated" }, // wrong type
    ];
    for (const resource of cases) {
      const { deps, store, gateway } = makeDeps();
      const publicId = await signed(deps);
      gateway.resources.set(publicId, {
        public_id: publicId,
        secure_url: "https://res.cloudinary.com/demo/image/upload/x.png",
        ...resource,
      });
      const result = await finaliseUpload(deps, { userId: 7, publicId });
      expect(result.ok).toBe(false);
      expect(gateway.destroyed).toContain(publicId);
      expect(store.files).toHaveLength(0);
      expect(store.intents[0].status).toBe("rejected");
    }
  });

  it("rejects other users' intents and missing objects without destroying", async () => {
    const { deps, gateway } = makeDeps();
    const publicId = await signed(deps);
    expect((await finaliseUpload(deps, { userId: 8, publicId })).status).toBe(404);
    const missing = await finaliseUpload(deps, { userId: 7, publicId });
    expect(missing.status).toBe(400);
    expect(gateway.destroyed).toHaveLength(0);
  });

  it("expires stale intents at finalise and destroys the object", async () => {
    const { deps, store, gateway } = makeDeps();
    const publicId = await signed(deps);
    store.intents[0].expiresAt = new Date(Date.now() - 1000);
    gateway.resources.set(publicId, {
      public_id: publicId, format: "png", bytes: 10, resource_type: "image",
      type: "upload", secure_url: "https://res.cloudinary.com/demo/image/upload/x.png",
    });
    const result = await finaliseUpload(deps, { userId: 7, publicId });
    expect(result.status).toBe(410);
    expect(gateway.destroyed).toContain(publicId);
    expect(store.intents[0].status).toBe("expired");
  });
});

describe("orphan sweep", () => {
  it("destroys expired never-finalised objects in bounded batches", async () => {
    const { deps, store, gateway } = makeDeps();
    for (let i = 0; i < 3; i++) {
      const result = await signUpload(deps, signInput);
      if (!result.ok) throw new Error("sign failed");
      gateway.resources.set(String(result.body.publicId), { public_id: result.body.publicId });
    }
    for (const intent of store.intents) intent.expiresAt = new Date(Date.now() - 1000);
    const first = await sweepExpiredUploadIntents(deps, 2);
    expect(first).toEqual({ scanned: 2, destroyed: 2, closed: 2 });
    const second = await sweepExpiredUploadIntents(deps, 50);
    expect(second).toEqual({ scanned: 1, destroyed: 1, closed: 1 });
    expect(gateway.resources.size).toBe(0);
    expect(store.intents.every((i) => i.status === "expired")).toBe(true);
  });
});

describe("own-cloud URL ownership", () => {
  const rows = [
    {
      id: 42,
      ownerId: 7,
      storagePath: "https://res.cloudinary.com/demo/image/upload/quillhive/profile/abc.png",
      publicId: "quillhive/profile/abc",
    },
  ];

  it("parses transform/version variants back to the public_id", () => {
    expect(
      parseOwnCloudinaryUrl(
        "https://res.cloudinary.com/demo/image/upload/w_400,c_limit/v123/quillhive/profile/abc.png",
        "demo",
      )?.publicId,
    ).toBe("quillhive/profile/abc");
    expect(parseOwnCloudinaryUrl("https://res.cloudinary.com/other/image/upload/x.png", "demo")).toBeNull();
    expect(parseOwnCloudinaryUrl("https://example.com/x.png", "demo")).toBeNull();
  });

  it("rejects claiming another user's upload by any URL variant", () => {
    const variant = "https://res.cloudinary.com/demo/image/upload/w_400/quillhive/profile/abc.png";
    expect(decideMediaOwnership(8, [variant], rows, "demo").ok).toBe(false);
    expect(decideMediaOwnership(7, [variant], rows, "demo").ok).toBe(true);
    expect(decideMediaOwnership(8, [rows[0].storagePath], rows, "demo").ok).toBe(false);
    expect(decideMediaOwnership(8, ["/api/file/42"], rows, "demo").ok).toBe(false);
  });

  it("rejects own-cloud URLs with no ownership row, allows plain external URLs", () => {
    const unrecorded = "https://res.cloudinary.com/demo/image/upload/quillhive/support/secret.png";
    expect(decideMediaOwnership(7, [unrecorded], rows, "demo").ok).toBe(false);
    expect(decideMediaOwnership(7, ["https://lh3.googleusercontent.com/avatar.png"], rows, "demo").ok).toBe(true);
    expect(decideMediaOwnership(7, ["https://res.cloudinary.com/other/image/upload/x.png"], rows, "demo").ok).toBe(true);
  });
});
