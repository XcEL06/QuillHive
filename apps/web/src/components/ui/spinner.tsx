import { Loader2Icon } from "lucide-react"

import { cn } from "@/lib/utils"
import { useT } from "@/lib/i18n";

function Spinner({ className }: { className?: string }) {
  const t = useT();
  return (
    <Loader2Icon
      role="status"
      aria-label={t("ui.loading", "Loading")}
      className={cn("size-4 animate-spin", className)}
    />
  )
}

export { Spinner }
