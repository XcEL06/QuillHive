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
      className="absolute bottom-full start-0 z-30 mb-1 flex max-w-[calc(100vw-1rem)] flex-wrap items-center gap-0.5 rounded-3xl border border-border bg-popover px-1.5 py-1 shadow-lg sm:rounded-full"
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
            className={`flex h-8 w-8 items-center justify-center rounded-full text-base leading-none min-[400px]:h-9 min-[400px]:w-9 min-[400px]:text-lg transition-transform hover:scale-125 focus-visible:scale-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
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

/**
 * Hold / hover / right-click to open the picker, shared by every surface
 * (post card, post detail, comment, Spark) so the gesture works the same
 * everywhere, including touch long-press where contextmenu alone is
 * unreliable. Spread `buttonHandlers` on the reaction button and
 * `containerHandlers` on the relatively positioned wrapper that also
 * holds the picker; in the button click handler, return early when
 * `consumeHoldClick()` is true so the release after a long-press does
 * not also toggle the reaction.
 */
export function useHoldToOpenPicker(setOpen: (open: boolean) => void) {
  const timerRef = useRef<number | null>(null);
  const triggeredRef = useRef(false);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  return {
    consumeHoldClick: () => {
      if (!triggeredRef.current) return false;
      triggeredRef.current = false;
      return true;
    },
    containerHandlers: {
      onMouseEnter: () => {
        clearTimer();
        timerRef.current = window.setTimeout(() => setOpen(true), 350);
      },
      onMouseLeave: () => {
        clearTimer();
        setOpen(false);
      },
    },
    buttonHandlers: {
      onPointerDown: (event: React.PointerEvent) => {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        triggeredRef.current = false;
        startRef.current = { x: event.clientX, y: event.clientY };
        clearTimer();
        timerRef.current = window.setTimeout(() => {
          triggeredRef.current = true;
          setOpen(true);
          navigator.vibrate?.(10);
        }, 450);
      },
      onPointerMove: (event: React.PointerEvent) => {
        const start = startRef.current;
        if (!start) return;
        // Moving (scrolling) cancels the long-press.
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) clearTimer();
      },
      onPointerUp: clearTimer,
      onPointerCancel: clearTimer,
      onPointerLeave: clearTimer,
      onContextMenu: (event: React.MouseEvent) => {
        event.preventDefault();
        clearTimer();
        triggeredRef.current = true;
        setOpen(true);
      },
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setOpen(true);
        }
      },
    },
  };
}
