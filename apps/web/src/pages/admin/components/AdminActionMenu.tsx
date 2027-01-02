import type { LucideIcon } from "lucide-react";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useT } from "@/lib/i18n";

export interface AdminRowAction {
  key: string;
  /** Visible, plain-language label - never an icon alone. */
  label: string;
  /** One short line explaining what the action does. */
  hint?: string;
  icon?: LucideIcon;
  destructive?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

/**
 * Compact, labelled overflow menu for Admin list rows.
 *
 * Rows keep at most one or two primary buttons visible (usually Inspect,
 * plus the workflow's main decision); everything else lives here so a row
 * never wraps into a wall of big buttons. The trigger always carries the
 * visible word "Actions", a tooltip, and a row-specific aria-label, and
 * every menu item is icon + label (+ optional hint), so nothing in an
 * Admin list is an unexplained icon.
 */
export default function AdminActionMenu({
  subject,
  actions,
}: {
  /** What the row is, e.g. "@username" or a group name. */
  subject: string;
  actions: AdminRowAction[];
}) {
  const t = useT();
  if (actions.length === 0) return null;
  const ariaLabel = t("ui.moreActionsFor", "More actions for {{v1}}", { v1: subject });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 shrink-0 px-2.5 text-xs"
          aria-label={ariaLabel}
          title={ariaLabel}
        >
          <MoreHorizontal className="me-1 h-3.5 w-3.5" aria-hidden="true" />
          {t("ui.actions", "Actions")}
          <ChevronDown className="ms-1 h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" aria-label={ariaLabel}>
        <DropdownMenuLabel className="truncate text-xs text-muted-foreground">{subject}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {actions.map((action) => {
          const Icon = action.icon;
          return (
            <span key={action.key} className="contents">
              {action.separatorBefore && <DropdownMenuSeparator />}
              <DropdownMenuItem
                disabled={action.disabled}
                onSelect={action.onSelect}
                className={`items-start py-2 ${action.destructive ? "text-destructive focus:bg-destructive/10 focus:text-destructive" : ""}`}
              >
                {Icon && <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
                <span className="min-w-0">
                  <span className="block text-[13px] font-medium leading-tight">{action.label}</span>
                  {action.hint && (
                    <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{action.hint}</span>
                  )}
                </span>
              </DropdownMenuItem>
            </span>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
