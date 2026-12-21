// Original QuillHive Spark background palette. These hex values/gradients
// were created for QuillHive (not copied from any other app's status
// palette). Only the KEY is stored on the Spark record; the server
// validates against the same key list (see
// apps/api/src/features/posts/sparkBackgrounds.ts — keep keys in sync).
// Every option pairs a background with a text color whose contrast ratio
// is >= 7:1 against both gradient stops.
export interface SparkBackground {
  key: string;
  /** CSS background value (gradient). */
  background: string;
  /** Paired readable text color. */
  textColor: string;
  /** i18n key suffix under spark.backgrounds.* */
  labelKey: string;
  /** English fallback label. */
  label: string;
}

export const SPARK_BACKGROUNDS: SparkBackground[] = [
  { key: "quill-ink", background: "linear-gradient(150deg, #101E3C 0%, #1D3461 100%)", textColor: "#FFFFFF", labelKey: "quillInk", label: "Quill Ink" },
  { key: "hive-ember", background: "linear-gradient(150deg, #6B2110 0%, #93400F 100%)", textColor: "#FFFFFF", labelKey: "hiveEmber", label: "Hive Ember" },
  { key: "lagoon-verse", background: "linear-gradient(150deg, #0B3542 0%, #115E59 100%)", textColor: "#FFFFFF", labelKey: "lagoonVerse", label: "Lagoon Verse" },
  { key: "violet-margin", background: "linear-gradient(150deg, #2A2666 0%, #4C1D95 100%)", textColor: "#FFFFFF", labelKey: "violetMargin", label: "Violet Margin" },
  { key: "forest-draft", background: "linear-gradient(150deg, #123B24 0%, #166534 100%)", textColor: "#FFFFFF", labelKey: "forestDraft", label: "Forest Draft" },
  { key: "plum-prose", background: "linear-gradient(150deg, #4A1259 0%, #701A75 100%)", textColor: "#FFFFFF", labelKey: "plumProse", label: "Plum Prose" },
  { key: "slate-sonnet", background: "linear-gradient(150deg, #1C2430 0%, #334155 100%)", textColor: "#FFFFFF", labelKey: "slateSonnet", label: "Slate Sonnet" },
  { key: "crimson-chapter", background: "linear-gradient(150deg, #641220 0%, #881337 100%)", textColor: "#FFFFFF", labelKey: "crimsonChapter", label: "Crimson Chapter" },
  { key: "parchment", background: "linear-gradient(150deg, #F3E5C3 0%, #EAD9AE 100%)", textColor: "#3B2A10", labelKey: "parchment", label: "Parchment" },
  { key: "mint-note", background: "linear-gradient(150deg, #D8EAD9 0%, #C4DFC8 100%)", textColor: "#1C3A2A", labelKey: "mintNote", label: "Mint Note" },
  { key: "sky-margin", background: "linear-gradient(150deg, #D9E6F5 0%, #C3D7EE 100%)", textColor: "#1D3557", labelKey: "skyMargin", label: "Sky Margin" },
  { key: "rose-draft", background: "linear-gradient(150deg, #F6DCE4 0%, #EFC3D2 100%)", textColor: "#571C30", labelKey: "roseDraft", label: "Rose Draft" },
];

export const SPARK_BACKGROUND_KEYS = SPARK_BACKGROUNDS.map((b) => b.key);

/** Resolve a stored key to its palette entry; null/unknown = default look. */
export function sparkBackgroundFor(key: string | null | undefined): SparkBackground | null {
  if (!key) return null;
  return SPARK_BACKGROUNDS.find((b) => b.key === key) ?? null;
}
