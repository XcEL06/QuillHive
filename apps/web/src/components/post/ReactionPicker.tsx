import React, { useEffect, useRef } from "react";
import { useT } from "@/lib/i18n";
import { REACTIONS, type ReactionType } from "./reactions";

/**
 * Floating row of reaction emojis shown above the Like button on
 * click-and-hold. Dismisses on selection, outside tap, or Escape.
 */
export function ReactionPicker({
  current,
  onPick,
  onClose,
}: {
  current: ReactionType | null;
  onPick: (type: ReactionType) => void;
  onClose: () => void;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    // Focus the current (or first) reaction so keyboard users can arrow/tab.
    const selected = ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    (selected ?? ref.current?.querySelector<HTMLButtonElement>("button"))?.focus();
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      role="radiogroup"
      aria-label={t("post.chooseReaction", "Choose a reaction")}
      className="absolute bottom-full start-0 z-30 mb-1 flex items-center gap-0.5 rounded-full border border-border bg-popover px-1.5 py-1 shadow-lg"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      data-testid="reaction-picker"
    >
      {REACTIONS.map((reaction) => {
        const label = t(reaction.labelKey, reaction.fallback);
        const isCurrent = current === reaction.type;
        return (
          <button
            key={reaction.type}
            type="button"
            role="radio"
            aria-checked={isCurrent}
            aria-label={label}
            title={label}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onPick(reaction.type);
            }}
            className={`flex h-9 w-9 items-center justify-center rounded-full text-lg leading-none transition-transform hover:scale-125 focus-visible:scale-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
              isCurrent ? "bg-primary/15 ring-2 ring-primary" : ""
            }`}
            data-testid={`reaction-option-${reaction.type}`}
          >
            <span aria-hidden="true">{reaction.emoji}</span>
          </button>
        );
      })}
    </div>
  );
}
