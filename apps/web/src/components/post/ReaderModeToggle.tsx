import { BookOpen, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useT } from "@/lib/i18n";

export function ReaderModeToggle({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const t = useT();
  return (
    <Button
      size="sm"
      variant={active ? 'default' : 'ghost'}
      onClick={onToggle}
      className="gap-2 text-muted-foreground data-[state=on]:text-foreground"
      title={active ? t("ui.exitReaderMode", "Exit reader mode") : t("ui.enterReaderMode", "Enter reader mode")}
    >
      {active ? <X className="w-4 h-4" /> : <BookOpen className="w-4 h-4" />}
      {active ? t("ui.exitReader", "Exit Reader") : t("profile.reader", "Reader")}
    </Button>
  );
}
