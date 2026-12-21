-- Spark background picker: stores the chosen palette KEY (original
-- QuillHive palette in apps/web/src/components/sparks/sparkBackgrounds.ts).
-- NULL preserves the classic default look for existing Sparks. The CHECK
-- constraint guarantees only known keys are ever stored (no arbitrary CSS).
-- Idempotent so it is safe where the column already landed.
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "spark_background" text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'posts_spark_background_check'
  ) THEN
    ALTER TABLE "posts" ADD CONSTRAINT "posts_spark_background_check"
      CHECK ("spark_background" IS NULL OR "spark_background" IN (
        'quill-ink', 'hive-ember', 'lagoon-verse', 'violet-margin',
        'forest-draft', 'plum-prose', 'slate-sonnet', 'crimson-chapter',
        'parchment', 'mint-note', 'sky-margin', 'rose-draft'
      ));
  END IF;
END $$;
