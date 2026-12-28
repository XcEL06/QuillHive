import { Star } from "lucide-react";
import { cn } from "@/lib/utils";

/** Read-only star row with an accessible label (never colour-only). */
export function StarsDisplay({
  value,
  size = "sm",
  label,
}: {
  value: number;
  size?: "sm" | "md";
  label?: string;
}) {
  const rounded = Math.round(value);
  return (
    <span
      role="img"
      aria-label={label ?? `${value} out of 5 stars`}
      className="inline-flex items-center gap-0.5"
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          aria-hidden="true"
          className={cn(
            size === "sm" ? "h-3.5 w-3.5" : "h-5 w-5",
            n <= rounded
              ? "fill-amber-400 text-amber-500"
              : "fill-transparent text-muted-foreground/40",
          )}
        />
      ))}
    </span>
  );
}

/** Compact "★ 4.8 (12)" aggregate chip for profile/workspace headers. */
export function RatingSummary({
  average,
  count,
  className,
}: {
  average: number | null;
  count: number;
  className?: string;
}) {
  if (average === null || count === 0) {
    return <span className={cn("text-xs text-muted-foreground", className)}>No reviews yet</span>;
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-sm", className)}>
      <StarsDisplay value={average} label={`Rated ${average} out of 5 from ${count} reviews`} />
      <span className="font-semibold">{average.toFixed(1)}</span>
      <span className="text-muted-foreground">({count} {count === 1 ? "review" : "reviews"})</span>
    </span>
  );
}

/** Accessible 1–5 star picker (radio group, keyboard friendly). */
export function StarsInput({
  value,
  onChange,
  name,
}: {
  value: number;
  onChange: (stars: number) => void;
  name: string;
}) {
  return (
    <div role="radiogroup" aria-label="Your rating" className="flex items-center gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={`${n} star${n === 1 ? "" : "s"}`}
          name={name}
          onClick={() => onChange(n)}
          className="rounded-md p-1 transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Star
            aria-hidden="true"
            className={cn(
              "h-7 w-7",
              n <= value
                ? "fill-amber-400 text-amber-500"
                : "fill-transparent text-muted-foreground/40",
            )}
          />
        </button>
      ))}
      <span className="ml-1 text-sm text-muted-foreground" aria-live="polite">
        {value > 0 ? `${value} / 5` : "Tap to rate"}
      </span>
    </div>
  );
}
