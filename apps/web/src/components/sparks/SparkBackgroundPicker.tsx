import { Check } from "lucide-react";
import { useT } from "@/lib/i18n";
import { SPARK_BACKGROUNDS } from "./sparkBackgrounds";

/**
 * Background picker for text Sparks: a radio group of original QuillHive
 * palette swatches plus a "Default" option (null = classic black).
 * Keyboard: native radio inputs, arrow keys move between options.
 */
export function SparkBackgroundPicker({
  value,
  onChange,
  previewText,
}: {
  value: string | null;
  onChange: (key: string | null) => void;
  previewText?: string;
}) {
  const t = useT();
  const selected = SPARK_BACKGROUNDS.find((b) => b.key === value) ?? null;
  const groupLabel = t("spark.background", "Spark background");

  return (
    <div className="w-full">
      <div
        role="radiogroup"
        aria-label={groupLabel}
        className="flex flex-wrap items-center gap-2"
      >
        <label className="relative cursor-pointer">
          <input
            type="radio"
            name="spark-background"
            value=""
            checked={value === null}
            onChange={() => onChange(null)}
            className="peer sr-only"
            aria-label={t("spark.backgroundDefault", "Default")}
          />
          <span
            className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-black text-white ring-offset-2 transition peer-checked:ring-2 peer-checked:ring-primary peer-focus-visible:ring-2 peer-focus-visible:ring-primary"
            title={t("spark.backgroundDefault", "Default")}
          >
            {value === null && <Check className="h-4 w-4" aria-hidden />}
          </span>
        </label>
        {SPARK_BACKGROUNDS.map((bg) => {
          const label = t(`spark.backgrounds.${bg.labelKey}`, bg.label);
          const isSelected = value === bg.key;
          return (
            <label key={bg.key} className="relative cursor-pointer">
              <input
                type="radio"
                name="spark-background"
                value={bg.key}
                checked={isSelected}
                onChange={() => onChange(bg.key)}
                className="peer sr-only"
                aria-label={label}
              />
              <span
                className="flex h-9 w-9 items-center justify-center rounded-full border border-black/10 ring-offset-2 transition peer-checked:ring-2 peer-checked:ring-primary peer-focus-visible:ring-2 peer-focus-visible:ring-primary"
                style={{ background: bg.background, color: bg.textColor }}
                title={label}
              >
                {isSelected && <Check className="h-4 w-4" aria-hidden />}
              </span>
            </label>
          );
        })}
      </div>
      <div
        aria-hidden
        data-testid="spark-background-preview"
        className="mt-3 flex min-h-24 items-center justify-center rounded-2xl px-5 py-4 text-center"
        style={{
          background: selected ? selected.background : "#000000",
          color: selected ? selected.textColor : "#FFFFFF",
        }}
      >
        <p className="text-base font-medium leading-relaxed break-words">
          {previewText?.trim() || t("spark.backgroundPreview", "Your spark will look like this")}
        </p>
      </div>
    </div>
  );
}
