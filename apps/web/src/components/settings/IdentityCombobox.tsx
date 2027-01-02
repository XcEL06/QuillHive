import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import {
  CUSTOM_IDENTITY_MAX_LENGTH,
  IDENTITY_VALUES,
  filterIdentityGroups,
  identityGroupLabel,
  identityLabel,
  identityOtherMatches,
  makeCustomIdentity,
  parseCustomIdentity,
} from '@/lib/identity';

interface IdentityComboboxProps {
  /** Stored value: a known slug, `other:<text>`, an unknown legacy value, or null. */
  value: string | null;
  onChange: (value: string | null) => void;
  /** Id for the trigger so the field label can point at it. */
  id?: string;
}

/**
 * Searchable "What best describes you" picker: grouped professions, skills
 * and roles with a search bar, a Not specified option, and an Other row
 * that reveals a custom text input stored as `other:<text>`.
 */
export function IdentityCombobox({ value, onChange, id }: IdentityComboboxProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState('');
  const customInputRef = useRef<HTMLInputElement>(null);

  const customValue = parseCustomIdentity(value);
  const isKnown = value !== null && (IDENTITY_VALUES as readonly string[]).includes(value);
  const isUnknownLegacy = value !== null && !isKnown && !customValue;
  const selectedLabel = identityLabel(value, t);

  // Keep the custom input in sync when a saved custom value arrives (or the
  // form resets), without clobbering text being typed while it is open.
  useEffect(() => {
    if (!customOpen) setCustomText(customValue ?? '');
  }, [customValue, customOpen]);

  useEffect(() => {
    if (open && customOpen) customInputRef.current?.focus();
  }, [open, customOpen]);

  const groups = useMemo(() => filterIdentityGroups(search, t), [search, t]);
  const showOther = identityOtherMatches(search, t);
  const showNotSpecified = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return t('settings.identityNotSpecified', 'Not specified').toLowerCase().includes(query);
  }, [search, t]);
  const hasResults = groups.length > 0 || showOther || showNotSpecified;

  const pick = (next: string | null) => {
    onChange(next);
    setCustomOpen(false);
    setSearch('');
    setOpen(false);
  };

  const openCustom = () => {
    setCustomText(customValue ?? '');
    setCustomOpen(true);
  };

  const useCustom = () => {
    const next = makeCustomIdentity(customText);
    if (next) pick(next);
  };

  const check = (selected: boolean) => (
    <Check className={cn('h-4 w-4 shrink-0', selected ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
  );

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setSearch('');
          setCustomOpen(false);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          className="mt-1.5 w-full justify-between rounded-lg font-normal"
        >
          <span className={cn('min-w-0 truncate text-start', !selectedLabel && 'text-muted-foreground')}>
            {selectedLabel ?? t('settings.identityPlaceholder', 'Choose what fits you best')}
          </span>
          <ChevronsUpDown className="ms-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-1rem)] p-0"
      >
        <Command shouldFilter={false}>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder={t('settings.identitySearchPlaceholder', 'Search professions, skills and roles')}
            aria-label={t('settings.identitySearchPlaceholder', 'Search professions, skills and roles')}
          />
          <CommandList className="max-h-[min(320px,55vh)]">
            {!hasResults && (
              <CommandEmpty>
                {t('settings.identityNoResults', 'No matching profession or role')}
              </CommandEmpty>
            )}
            {showNotSpecified && (
              <CommandGroup>
                <CommandItem value="__not-specified" onSelect={() => pick(null)}>
                  {check(value === null)}
                  <span className="min-w-0 truncate">
                    {t('settings.identityNotSpecified', 'Not specified')}
                  </span>
                </CommandItem>
                {isUnknownLegacy && (
                  <CommandItem value={`__current-${value}`} onSelect={() => pick(value)}>
                    {check(true)}
                    <span className="min-w-0 truncate">{value}</span>
                  </CommandItem>
                )}
              </CommandGroup>
            )}
            {groups.map((group) => (
              <CommandGroup key={group.id} heading={identityGroupLabel(group, t)}>
                {group.values.map((identity) => (
                  <CommandItem
                    key={identity}
                    value={identity}
                    onSelect={() => pick(identity)}
                    aria-selected={value === identity}
                  >
                    {check(value === identity)}
                    <span className="min-w-0 truncate">{identityLabel(identity, t)}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
            {showOther && (
              <CommandGroup>
                <CommandItem
                  value="other"
                  onSelect={openCustom}
                  aria-selected={value === 'other' || customValue !== null}
                >
                  {check(value === 'other' || customValue !== null)}
                  <span className="min-w-0 truncate">
                    {customValue ?? identityLabel('other', t)}
                  </span>
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
          {customOpen && (
            <div className="space-y-2 border-t border-border p-3">
              <div className="flex items-center gap-2">
                <Input
                  ref={customInputRef}
                  value={customText}
                  maxLength={CUSTOM_IDENTITY_MAX_LENGTH}
                  onChange={(event) => setCustomText(event.target.value)}
                  onKeyDown={(event) => {
                    // Keep cmdk from treating Enter/arrows typed here as
                    // list navigation or selection.
                    if (['Enter', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
                      event.stopPropagation();
                    }
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      useCustom();
                    }
                  }}
                  placeholder={t('settings.identityOtherPlaceholder', 'Type your profession or role')}
                  aria-label={t('settings.identityOtherPlaceholder', 'Type your profession or role')}
                  className="min-w-0 flex-1 rounded-lg"
                />
                <Button
                  type="button"
                  size="sm"
                  className="shrink-0 rounded-lg"
                  disabled={!customText.trim()}
                  onClick={useCustom}
                >
                  {t('settings.identityUseThis', 'Use this')}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {t('settings.identityOtherHint', 'Up to 60 characters. This appears on your profile.')}
              </p>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
