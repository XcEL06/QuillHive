import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { InlineTranslate } from "@/components/post/InlineTranslate";
import { detectLanguage, shouldOfferTranslation } from "@/lib/languageDetect";
import { IDENTITY_VALUES, identityLabel } from "@/lib/identity";

const SPANISH = "El zorro y el perro están con nosotros para este día porque es muy bueno";
const ENGLISH = "The quick brown fox and the dog are with us for this";

describe("InlineTranslate offer logic", () => {
  it("shows Translate for a comment not in the viewer's language", () => {
    const html = renderToStaticMarkup(
      <InlineTranslate entityType="comment" entityId={3} text={SPANISH} />,
    );
    expect(html).toContain("Translate");
  });

  it("hides Translate when the text is already in the viewer's language", () => {
    const html = renderToStaticMarkup(
      <InlineTranslate entityType="comment" entityId={4} text={ENGLISH} />,
    );
    expect(html).not.toContain("Translate");
  });

  it("hides Translate for too-short text", () => {
    const html = renderToStaticMarkup(
      <InlineTranslate entityType="post" entityId={5} text="Hola" />,
    );
    expect(html).toBe("");
  });

  it("detector matches the server thresholds", () => {
    expect(detectLanguage(SPANISH)?.lang).toBe("es");
    expect(shouldOfferTranslation(SPANISH, "es")).toBeNull();
    expect(shouldOfferTranslation(ENGLISH, "ja")?.lang).toBe("en");
  });
});

describe("identity labels (What best describes you)", () => {
  const t = (_key: string, fallback?: string) => fallback ?? _key;

  it("labels new and legacy values", () => {
    expect(identityLabel("creator", t)).toBe("Creator");
    expect(identityLabel("hobbyist", t)).toBe("Hobbyist");
    expect(identityLabel("other", t)).toBe("Other");
    expect(identityLabel("professional", t)).toBe("Professional");
    expect(identityLabel("writer", t)).toBe("Writer");
    expect(identityLabel(null, t)).toBeNull();
    // Unknown legacy values display as stored instead of disappearing.
    expect(identityLabel("unknown-value", t)).toBe("unknown-value");
    expect(identityLabel("radiographer", t)).toBe("Radiographer");
    expect(identityLabel("other:Beekeeper", t)).toBe("Beekeeper");
  });

  it("offers creator/student/professional/hobbyist/other plus legacy options", () => {
    for (const value of ["creator", "student", "professional", "hobbyist", "other", "reader", "writer", "artist", "builder", "community", "everyone"]) {
      expect(IDENTITY_VALUES).toContain(value);
    }
  });
});
