import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/api-client-react", () => ({
  setAuthTokenGetter: vi.fn(),
  setUnauthorizedHandler: vi.fn(),
}));

// Regression: uploads were "completely broken" and every failure was
// reported as a generic message, hiding the real server/storage reason.
describe("uploadFile", () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    store.set("qh_token", "token-1");
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
    vi.resetModules();
  });

  it("sends multipart field 'file' + 'category' with no manual Content-Type", async () => {
    let captured: { url: string; init?: RequestInit } | null = null;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      captured = { url: String(url), init };
      return new Response(
        JSON.stringify({ id: 42, url: "/api/file/42", provider: "local" }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }));

    const { uploadFile } = await import("@/lib/uploadFile");
    const file = new File(["hello"], "hello.txt", { type: "text/plain" });
    const uploaded = await uploadFile(file, "profile");

    expect(uploaded.url).toBe("/api/file/42");
    expect(captured!.url).toContain("/api/upload");
    const body = captured!.init?.body as FormData;
    expect(body).toBeInstanceOf(FormData);
    expect((body.get("file") as File).name).toBe("hello.txt");
    expect(body.get("category")).toBe("profile");
    // Explicitly setting multipart/form-data without a boundary breaks multer;
    // the browser must generate it.
    const headers = new Headers(captured!.init?.headers);
    expect(headers.get("Content-Type")).toBeNull();
    expect(headers.get("Authorization")).toBe("Bearer token-1");
  });

  it("surfaces the server's real storage error instead of a generic message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(
        JSON.stringify({
          error:
            "Durable file storage is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET on the API service.",
        }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      ),
    ));

    const { uploadFile } = await import("@/lib/uploadFile");
    const file = new File(["x"], "a.png", { type: "image/png" });
    await expect(uploadFile(file, "profile")).rejects.toThrow(/CLOUDINARY_CLOUD_NAME/);
  });

  it("rejects empty and oversize files before sending anything", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { uploadFile } = await import("@/lib/uploadFile");
    await expect(uploadFile(new File([], "empty.png", { type: "image/png" }))).rejects.toThrow(/empty/);
    const big = new File([new Uint8Array(1024)], "big.png", { type: "image/png" });
    Object.defineProperty(big, "size", { value: 51 * 1024 * 1024 });
    await expect(uploadFile(big)).rejects.toThrow(/50 MB/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never returns a broken/empty URL from a malformed success response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    ));
    const { uploadFile } = await import("@/lib/uploadFile");
    await expect(
      uploadFile(new File(["x"], "a.png", { type: "image/png" })),
    ).rejects.toThrow(/without a file URL/);
  });
});
