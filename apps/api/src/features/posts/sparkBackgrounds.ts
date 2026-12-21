// Allowed Spark background keys. The palette itself (original QuillHive
// hex/gradient values) lives in the web app:
// apps/web/src/components/sparks/sparkBackgrounds.ts — keep keys in sync.
// Only keys are stored/accepted; arbitrary CSS/URLs from clients are
// rejected so a stored value can never inject styles.
export const SPARK_BACKGROUND_KEYS = [
  "quill-ink",
  "hive-ember",
  "lagoon-verse",
  "violet-margin",
  "forest-draft",
  "plum-prose",
  "slate-sonnet",
  "crimson-chapter",
  "parchment",
  "mint-note",
  "sky-margin",
  "rose-draft",
] as const;

export type SparkBackgroundKey = (typeof SPARK_BACKGROUND_KEYS)[number];

export function isSparkBackgroundKey(value: unknown): value is SparkBackgroundKey {
  return typeof value === "string" && (SPARK_BACKGROUND_KEYS as readonly string[]).includes(value);
}
