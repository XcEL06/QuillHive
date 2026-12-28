import { useEffect, useRef, useState } from 'react';
import { Heart, Sparkles, Feather, BookOpen, Flame, Crown, Coffee, Zap } from 'lucide-react';
import { apiFetch } from '@/lib/api';

/** Original writer/artist appreciation taxonomy, restored alongside
 *  reactions: Inspiring / Beautiful / Insightful / Brave / Masterpiece /
 *  Helpful / Energizing / Heartfelt. Backed by the existing
 *  POST /api/posts/:id/appreciate endpoint (toggle semantics). */
export const APPRECIATIONS = [
  { type: 'inspiring', icon: Sparkles, label: 'Inspiring', description: 'Moved me to create', color: 'text-purple-500' },
  { type: 'beautiful', icon: Feather, label: 'Beautiful', description: 'Elegant and graceful', color: 'text-pink-500' },
  { type: 'insightful', icon: BookOpen, label: 'Insightful', description: 'Made me think deeply', color: 'text-blue-500' },
  { type: 'brave', icon: Flame, label: 'Brave', description: 'Fearless expression', color: 'text-orange-500' },
  { type: 'masterpiece', icon: Crown, label: 'Masterpiece', description: 'Exceptional work', color: 'text-amber-500' },
  { type: 'helpful', icon: Coffee, label: 'Helpful', description: 'Useful advice', color: 'text-emerald-500' },
  { type: 'energizing', icon: Zap, label: 'Energizing', description: 'Lit a fire in me', color: 'text-yellow-500' },
  { type: 'heartfelt', icon: Heart, label: 'Heartfelt', description: 'Emotionally touching', color: 'text-rose-500' },
] as const;

export function AppreciationPicker({ postId }: { postId: number }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const load = async () => {
    if (loaded) return;
    try {
      const res = await apiFetch(`/api/posts/${postId}/appreciations`);
      if (res.ok) {
        const data = await res.json();
        setTotal(typeof data.total === 'number' ? data.total : 0);
      }
    } catch { /* count is decorative; picker still works */ }
    setLoaded(true);
  };

  const pick = async (type: string) => {
    if (busy) return;
    setBusy(true);
    const previous = selected;
    setSelected(previous === type ? null : type);
    setOpen(false);
    try {
      const res = await apiFetch(`/api/posts/${postId}/appreciate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type }),
      });
      if (!res.ok) throw new Error('appreciate failed');
      const data = await res.json();
      if (data.action === 'removed') { setSelected(null); setTotal((n) => Math.max(0, n - 1)); }
      else if (data.action === 'added') { setSelected(type); setTotal((n) => n + 1); }
      else setSelected(type);
    } catch {
      setSelected(previous);
    } finally {
      setBusy(false);
    }
  };

  const CurrentIcon = APPRECIATIONS.find((a) => a.type === selected)?.icon ?? Sparkles;
  const currentLabel = APPRECIATIONS.find((a) => a.type === selected)?.label;

  return (
    <div className="relative flex-1" ref={ref}>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); void load(); setOpen((o) => !o); }}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={currentLabel ? `Appreciated: ${currentLabel}. Change appreciation` : 'Appreciate this post'}
        title="Appreciate"
        data-testid={`button-appreciate-${postId}`}
        className={`flex min-h-11 w-full items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-[13px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          selected ? 'bg-purple-500/10 text-purple-600 dark:text-purple-400' : 'hover:bg-purple-500/10 hover:text-purple-600'
        }`}
      >
        <CurrentIcon className="h-[18px] w-[18px]" aria-hidden="true" />
        {total > 0 && <span>{total}</span>}
      </button>
      {open && (
        <div
          className="absolute bottom-full left-1/2 z-50 mb-2 w-64 -translate-x-1/2 rounded-xl border border-border bg-popover p-3 shadow-xl"
          onClick={(e) => e.stopPropagation()}
          role="menu"
          aria-label="How did this make you feel?"
        >
          <p className="mb-2 px-1 text-xs font-medium text-muted-foreground">How did this make you feel?</p>
          <div className="grid grid-cols-4 gap-1">
            {APPRECIATIONS.map((a) => {
              const Icon = a.icon;
              return (
                <button
                  key={a.type}
                  type="button"
                  role="menuitem"
                  title={a.description}
                  onClick={() => void pick(a.type)}
                  className={`flex flex-col items-center gap-1 rounded-lg p-2 transition-colors ${
                    selected === a.type ? 'bg-purple-500/15' : 'hover:bg-muted'
                  }`}
                >
                  <Icon className={`h-5 w-5 ${a.color}`} aria-hidden="true" />
                  <span className="text-[11px] font-medium leading-none">{a.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
