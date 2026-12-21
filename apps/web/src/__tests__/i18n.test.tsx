import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// setLang(saveToBackend) PUTs through apiFetch; mock it so persistence
// success/failure can be exercised without a server.
vi.mock("../lib/api", () => ({ apiFetch: vi.fn() }));

const LOCALES: Record<string, unknown> = {
  en: {
    nav: { home: "Home", onlyEnglish: "Only in English" },
    common: { greeting: "Hello {{name}}" },
  },
  es: {
    nav: { home: "Inicio" },
    common: { greeting: "Hola {{name}}" },
  },
  fr: { nav: { home: "Accueil" } },
  ar: { nav: { home: "الرئيسية" } },
};

const storage = new Map<string, string>();
const documentStub = { documentElement: { dir: "", lang: "" } };

function stubFetch(overrides?: (url: string) => Promise<Response> | null) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const overridden = overrides?.(String(url));
      if (overridden) return overridden;
      const match = String(url).match(/\/locales\/(\w+)\.json/);
      const bundle = match ? LOCALES[match[1]] : undefined;
      if (!bundle) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(bundle), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
}

async function loadI18n() {
  const api = await import("../lib/api");
  const i18n = await import("@/lib/i18n");
  return { apiFetch: api.apiFetch as ReturnType<typeof vi.fn>, ...i18n };
}

beforeEach(() => {
  storage.clear();
  documentStub.documentElement.dir = "";
  documentStub.documentElement.lang = "";
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
  vi.stubGlobal("document", documentStub);
  vi.stubGlobal("navigator", { language: "en-US", languages: ["en-US"] });
  stubFetch();
  vi.resetModules();
});

// Regression: useT() selected the store's `t`, whose identity never
// changed, so zustand's selector equality meant components using only
// useT() never re-rendered when the language changed — picking a new
// language in Settings appeared to do nothing until a full reload.
describe("language switching re-renders keyed UI text", () => {
  it("changes t identity and rendered text without reload, and persists", async () => {
    const { apiFetch, useI18n, useT } = await loadI18n();
    apiFetch.mockResolvedValue(new Response(JSON.stringify({ lang: "es" }), { status: 200 }));

    function Label() {
      const t = useT();
      return createElement("span", null, t("nav.home", "Home"));
    }

    await useI18n.getState().init();
    expect(renderToStaticMarkup(createElement(Label))).toContain("Home");
    const tBefore = useI18n.getState().t;

    await useI18n.getState().setLang("es", true);

    // New t identity is what makes zustand notify useT() subscribers.
    expect(useI18n.getState().t).not.toBe(tBefore);
    expect(renderToStaticMarkup(createElement(Label))).toContain("Inicio");
    expect(useI18n.getState().lang).toBe("es");
    expect(storage.get("qh_lang")).toBe("es");
    expect(documentStub.documentElement.lang).toBe("es");
    expect(documentStub.documentElement.dir).toBe("ltr");
    // Persisted to the account so it applies on next login / new device.
    expect(apiFetch).toHaveBeenCalledWith(
      "/api/user/language",
      expect.objectContaining({ method: "PUT", body: JSON.stringify({ lang: "es" }) }),
    );
  });

  it("applies RTL for Arabic and restores the stored language on init", async () => {
    storage.set("qh_lang", "ar");
    const { useI18n } = await loadI18n();
    await useI18n.getState().init();
    expect(useI18n.getState().lang).toBe("ar");
    expect(useI18n.getState().dir).toBe("rtl");
    expect(documentStub.documentElement.dir).toBe("rtl");
    expect(useI18n.getState().t("nav.home", "Home")).toBe("الرئيسية");
  });

  it("falls back to English for missing keys and never renders raw keys", async () => {
    const { useI18n } = await loadI18n();
    await useI18n.getState().init();
    await useI18n.getState().setLang("es");
    const t = useI18n.getState().t;
    // Present in en.json, absent from es.json: English, not the raw key.
    expect(t("nav.onlyEnglish")).toBe("Only in English");
    // Absent everywhere: humanized label, not "settings.someMissingKey".
    expect(t("settings.someMissingKey")).toBe("Some Missing Key");
    // Interpolation placeholders are preserved/substituted.
    expect(t("common.greeting", "Hello {{name}}", { name: "Ada" })).toBe("Hola Ada");
  });

  it("surfaces backend sync failure instead of swallowing it", async () => {
    const { apiFetch, useI18n } = await loadI18n();
    // apiFetch does not throw on HTTP errors; setLang must check res.ok.
    apiFetch.mockResolvedValue(
      new Response(JSON.stringify({ error: "Could not save language" }), { status: 500 }),
    );
    await useI18n.getState().init();
    await expect(useI18n.getState().setLang("es", true)).rejects.toThrow("Could not save language");
    // Local change stays applied and is recorded as an error for the UI.
    expect(useI18n.getState().lang).toBe("es");
    expect(useI18n.getState().error).toContain("Could not save language");
  });

  it("surfaces locale bundle failure and renders English fallback", async () => {
    stubFetch((url) =>
      url.includes("/locales/es.json")
        ? Promise.resolve(new Response("missing", { status: 404 }))
        : null,
    );
    const { useI18n } = await loadI18n();
    await useI18n.getState().init();
    await expect(useI18n.getState().setLang("es")).rejects.toThrow(/Could not load/);
    expect(useI18n.getState().t("nav.home", "Home")).toBe("Home");
  });

  it("init does not clobber a language applied while it was loading", async () => {
    storage.set("qh_lang", "es");
    let releaseSpanish!: () => void;
    const spanishGate = new Promise<void>((resolve) => { releaseSpanish = resolve; });
    stubFetch((url) => {
      if (!url.includes("/locales/es.json")) return null;
      return spanishGate.then(
        () => new Response(JSON.stringify(LOCALES.es), { status: 200 }),
      );
    });
    const { useI18n } = await loadI18n();
    const initPromise = useI18n.getState().init();
    // e.g. the account language applied after login mid-init.
    await useI18n.getState().setLang("fr");
    expect(useI18n.getState().lang).toBe("fr");
    releaseSpanish();
    await initPromise;
    expect(useI18n.getState().lang).toBe("fr");
    expect(useI18n.getState().t("nav.home", "Home")).toBe("Accueil");
  });
});
