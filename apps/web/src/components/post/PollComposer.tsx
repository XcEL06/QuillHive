import { useEffect, useState } from 'react';
import { Plus, Trash2, BarChart3 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useT } from "@/lib/i18n";

export interface DraftPoll {
  question: string;
  options: string[];
  allowMultiple: boolean;
}

interface Props {
  value: DraftPoll | null;
  onChange: (next: DraftPoll | null) => void;
  showToggle?: boolean;
  optionsLocked?: boolean;
  heading?: string;
}

export function PollComposer({ value, onChange, showToggle = true, optionsLocked = false, heading = 'Add a poll' }: Props) {
  const t = useT();
  const [enabled, setEnabled] = useState(!!value);

  useEffect(() => setEnabled(!!value), [value]);

  function ensureEnabled() {
    if (!enabled) {
      setEnabled(true);
      onChange({ question: '', options: ['', ''], allowMultiple: false });
    }
  }

  function update(patch: Partial<DraftPoll>) {
    onChange({ ...(value ?? { question: '', options: ['', ''], allowMultiple: false }), ...patch });
  }

  return (
    <div className="border border-border rounded-xl p-4 bg-card/40">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-primary" />
          <span className="font-medium text-sm">{heading}</span>
        </div>
        {showToggle && (
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => {
              setEnabled(checked);
              if (checked) ensureEnabled();
              else onChange(null);
            }}
          />
        )}
      </div>

      {enabled && value && (
        <div className="space-y-3">
          <div>
            <Label className="text-xs text-muted-foreground">{t("groups.question", "Question")}</Label>
            <Input
              value={value.question}
              onChange={(e) => update({ question: e.target.value })}
              placeholder={t("ui.askYourReadersSomething", "Ask your readers something…")}
              maxLength={280}
            />
          </div>

          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground">{t("ui.options", "Options")}</Label>
            {value.options.map((opt, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <Input
                  value={opt}
                  disabled={optionsLocked}
                  onChange={(e) => {
                    const next = [...value.options];
                    next[idx] = e.target.value;
                    update({ options: next });
                  }}
                  placeholder={t("ui.option", "Option {{v1}}", { v1: idx + 1 })}
                  maxLength={120}
                />
                {value.options.length > 2 && !optionsLocked && (
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => update({ options: value.options.filter((_, i) => i !== idx) })}
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                )}
              </div>
            ))}
            {value.options.length < 8 && !optionsLocked && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => update({ options: [...value.options, ''] })}
                className="gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> {t("ui.addOption", "Add option")}
              </Button>
            )}
          </div>

          {optionsLocked && <p className="text-xs text-muted-foreground">{t("ui.optionsAndVotingRulesAreLocked", "Options and voting rules are locked after the first vote. You can still edit the question.")}</p>}
          <label className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">{t("ui.allowMultipleSelections", "Allow multiple selections")}</span>
            <Switch
              checked={value.allowMultiple}
              disabled={optionsLocked}
              onCheckedChange={(checked) => update({ allowMultiple: checked })}
            />
          </label>
        </div>
      )}
    </div>
  );
}
