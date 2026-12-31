import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/api-client-react", () => ({
  setAuthTokenGetter: vi.fn(),
  setUnauthorizedHandler: vi.fn(),
}));

// Signed direct uploads: sign (JSON) -> bytes straight to Cloudinary via
// XHR with progress -> finalise (JSON). File bytes must never be sent to
// our API in production mode.
describe("uploadFile (signed direct upload)", () => {
  const store = new Map<string, string>();
  let xhrRequests: Array<{ url: string; form: FormData; headers: Record<string, string> }> = [];
  let xhrResponder: (url: string) => { status: number; body: unknown } = () => ({
    status: 200,
    body: { public_id: "quillhive/profile/abc" },
  });

  class FakeXHR {
    upload: { onprogress: ((event: any) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    status = 0;
    responseText = "";
    private url = "";
    private headers: Record<string, string> = {};
    open(_method: string, url: string) {
      this.url = url;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    send(form: FormData) {
      xhrRequests.push({ url: this.url, form, headers: this.headers });
      this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
      const { status, body } = xhrResponder(this.url);
      this.status = status;
      this.responseText = JSON.stringify(body);
      this.onload?.();
    }
  }

  beforeEach(() => {
    store.clear();
    store.set("qh_token", "token-1");
    xhrRequests = [];
    xhrResponder = () => ({ status: 200, body: { public_id: "quillhive/profile/abc" } });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
    vi.stubGlobal("XMLHttpRequest", FakeXHR);
    vi.resetModules();
  });

  function jsonResponse(status: number, body: unknown) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  it("signs, uploads bytes directly to Cloudinary with progress, then finalises", async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      fetchCalls.push({ url: String(url), init });
      if (String(url).includes("/api/upload/sign")) {
        return jsonResponse(201, {
          mode: "cloudinary",
          publicId: "quillhive/profile/abc",
          uploadUrl: "https://api.cloudinary.com/v1_1/demo/image/upload",
          params: {
            allowed_formats: "png",
            folder: "quillhive/profile",
            overwrite: false,
            public_id: "abc",
            timestamp: 123,
            type: "upload",
            api_key: "key",
            signature: "sig",
          },
        });
      }
      if (String(url).includes("/api/upload/finalise")) {
        return jsonResponse(201, {
          id: 42,
          url: "https://res.cloudinary.com/demo/image/upload/quillhive/profile/abc.png",
          provider: "cloudinary",
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }));

    const { uploadFile } = await import("@/lib/uploadFile");
    const progress: number[] = [];
    const file = new File(["hello"], "a.png", { type: "image/png" });
    const uploaded = await uploadFile(file, "profile", (pct) => progress.push(pct));

    expect(uploaded.id).toBe(42);
    expect(uploaded.url).toContain("res.cloudinary.com");
    // API only ever saw small JSON sign/finalise calls — no file bytes.
    expect(fetchCalls).toHaveLength(2);
    for (const call of fetchCalls) {
      expect(call.init?.body).toBeTypeOf("string");
      expect(String(call.init?.body)).not.toContain("hello");
    }
    expect(JSON.parse(String(fetchCalls[0].init?.body))).toMatchObject({
      filename: "a.png",
      mimeType: "image/png",
      sizeBytes: 5,
      category: "profile",
    });
    expect(JSON.parse(String(fetchCalls[1].init?.body))).toEqual({
      publicId: "quillhive/profile/abc",
    });
    // Bytes went to Cloudinary with the signed params, no auth header.
    expect(xhrRequests).toHaveLength(1);
    expect(xhrRequests[0].url).toBe("https://api.cloudinary.com/v1_1/demo/image/upload");
    expect((xhrRequests[0].form.get("file") as File).name).toBe("a.png");
    expect(xhrRequests[0].form.get("signature")).toBe("sig");
    expect(xhrRequests[0].form.get("folder")).toBe("quillhive/profile");
    expect(xhrRequests[0].headers.Authorization).toBeUndefined();
    expect(progress).toContain(48); // 50% of bytes, scaled to reserve finalise
    expect(progress[progress.length - 1]).toBe(100);
  });

  it("shows a clear unavailable message when storage is not configured (503)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      jsonResponse(503, {
        error: "File storage is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET on the API service.",
        code: "storage_unconfigured",
        missing: ["CLOUDINARY_CLOUD_NAME"],
      }),
    ));
    const { uploadFile } = await import("@/lib/uploadFile");
    await expect(
      uploadFile(new File(["x"], "a.png", { type: "image/png" }), "profile"),
    ).rejects.toThrow(/Uploads are unavailable right now: file storage is not configured/);
    expect(xhrRequests).toHaveLength(0);
  });

  it("mirrors server caps and allowlist before sending anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { uploadFile, maxUploadBytes } = await import("@/lib/uploadFile");
    expect(maxUploadBytes("image/png", "profile")).toBe(5 * 1024 * 1024);
    expect(maxUploadBytes("image/png", "support")).toBe(10 * 1024 * 1024);
    expect(maxUploadBytes("image/png", "post")).toBe(15 * 1024 * 1024);
    expect(maxUploadBytes("audio/mpeg", "general")).toBe(25 * 1024 * 1024);
    expect(maxUploadBytes("video/mp4", "spark")).toBe(25 * 1024 * 1024);
    expect(maxUploadBytes("video/mp4", "motion")).toBe(50 * 1024 * 1024);
    expect(maxUploadBytes("application/pdf", "general")).toBe(20 * 1024 * 1024);

    const sized = (name: string, type: string, size: number) => {
      const file = new File(["x"], name, { type });
      Object.defineProperty(file, "size", { value: size });
      return file;
    };
    await expect(uploadFile(new File([], "empty.png", { type: "image/png" }))).rejects.toThrow(/empty/);
    await expect(uploadFile(sized("a.png", "image/png", 6 * 1024 * 1024), "profile")).rejects.toThrow(/5 MB/);
    await expect(uploadFile(sized("a.png", "image/png", 16 * 1024 * 1024), "post")).rejects.toThrow(/15 MB/);
    await expect(uploadFile(sized("a.mp4", "video/mp4", 26 * 1024 * 1024), "spark")).rejects.toThrow(/25 MB/);
    await expect(uploadFile(sized("a.svg", "image/svg+xml", 100))).rejects.toThrow(/not allowed/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(xhrRequests).toHaveLength(0);
  });

  it("uses the multipart endpoint only when the server says local dev mode", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/api/upload/sign")) return jsonResponse(200, { mode: "local" });
      throw new Error(`unexpected fetch ${url}`);
    }));
    xhrResponder = () => ({ status: 201, body: { id: 42, url: "/api/file/42", provider: "local" } });
    const { uploadFile } = await import("@/lib/uploadFile");
    const uploaded = await uploadFile(new File(["hello"], "hello.txt", { type: "text/plain" }), "general");
    expect(uploaded.url).toBe("/api/file/42");
    expect(xhrRequests).toHaveLength(1);
    expect(xhrRequests[0].url).toContain("/api/upload");
    expect(xhrRequests[0].headers.Authorization).toBe("Bearer token-1");
    expect((xhrRequests[0].form.get("file") as File).name).toBe("hello.txt");
    expect(xhrRequests[0].form.get("category")).toBe("general");
  });

  it("surfaces Cloudinary and finalise failures with their real reason", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/api/upload/sign")) {
        return jsonResponse(201, {
          mode: "cloudinary",
          publicId: "quillhive/post/abc",
          uploadUrl: "https://api.cloudinary.com/v1_1/demo/image/upload",
          params: { signature: "sig" },
        });
      }
      return jsonResponse(413, { error: "The uploaded file is larger than declared." });
    }));
    xhrResponder = () => ({ status: 400, body: { error: { message: "Invalid Signature" } } });
    const { uploadFile } = await import("@/lib/uploadFile");
    await expect(
      uploadFile(new File(["x"], "a.png", { type: "image/png" }), "post"),
    ).rejects.toThrow(/Invalid Signature/);

    xhrResponder = () => ({ status: 200, body: { public_id: "quillhive/post/abc" } });
    await expect(
      uploadFile(new File(["x"], "a.png", { type: "image/png" }), "post"),
    ).rejects.toThrow(/larger than declared/);
  });

  it("never returns a broken/empty URL from a malformed finalise response", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/api/upload/sign")) {
        return jsonResponse(201, {
          mode: "cloudinary",
          publicId: "quillhive/post/abc",
          uploadUrl: "https://api.cloudinary.com/v1_1/demo/image/upload",
          params: { signature: "sig" },
        });
      }
      return jsonResponse(201, { ok: true });
    }));
    const { uploadFile } = await import("@/lib/uploadFile");
    await expect(
      uploadFile(new File(["x"], "a.png", { type: "image/png" }), "post"),
    ).rejects.toThrow(/without a file URL/);
  });
});
