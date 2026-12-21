import { Globe, Check } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { SUPPORTED_LANGS, useI18n, useLang, useT } from "@/lib/i18n";
import { useToast } from "@/hooks/use-toast";

interface LanguageSwitcherProps {
  variant?: "button" | "ghost" | "inline";
  saveToBackend?: boolean;
  align?: "start" | "center" | "end";
}

export function LanguageSwitcher({ variant = "ghost", saveToBackend = false, align = "end" }: LanguageSwitcherProps) {
  const lang = useLang();
  const t = useT();
  const setLang = useI18n((s) => s.setLang);
  const { toast } = useToast();
  const current = SUPPORTED_LANGS.find((l) => l.code === lang) ?? SUPPORTED_LANGS[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant={variant === "button" ? "outline" : "ghost"}
          size={variant === "inline" ? "sm" : "icon"}
          className={variant === "inline" ? "h-8 px-2 gap-1.5 rounded-full" : "rounded-full"}
          aria-label={t('settings.selectLanguage', 'Select language')}
          data-testid="button-language-switcher"
        >
          <Globe className="w-4 h-4" />
          {variant === "inline" && <span className="text-xs font-medium">{current.code.toUpperCase()}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-48 rounded-2xl">
        <DropdownMenuLabel className="text-xs">{t('settings.language')}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {SUPPORTED_LANGS.map((l) => (
          <DropdownMenuItem
            key={l.code}
            onClick={() => {
              setLang(l.code, saveToBackend).catch((error) => {
                toast({
                  title: t('settings.languageSyncFailed', 'Language applied on this device, but could not be saved to your account.'),
                  description: error instanceof Error ? error.message : undefined,
                  variant: 'destructive',
                });
              });
            }}
            className="cursor-pointer flex items-center justify-between"
            data-testid={`option-lang-${l.code}`}
          >
            <span dir={l.dir}>{l.name}</span>
            {l.code === lang && <Check className="w-4 h-4 text-primary" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
