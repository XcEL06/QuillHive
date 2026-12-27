import { useLocation } from 'wouter';
import { motion } from 'framer-motion';
import { FileText, Zap, Film, BarChart2, Link2, X } from 'lucide-react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';
import { useFeature } from '@/lib/features';
import { useAuthStore } from '@/store/auth';
import { useT } from '@/lib/i18n';

interface CreateTypeSelectorProps {
  open: boolean;
  onClose: () => void;
}

interface CreateOption {
  href: string;
  icon: React.ElementType;
  label: string;
  description: string;
  color: string;
  lightBg: string;
  border: string;
}

function OptionCard({ opt, onClose }: { opt: CreateOption; onClose: () => void }) {
  const [, navigate] = useLocation();
  const Icon = opt.icon;
  return (
    <motion.button
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.98 }}
      onClick={() => { onClose(); navigate(opt.href); }}
      className={`w-full flex min-h-14 items-center gap-3 px-3.5 py-2.5 rounded-xl border ${opt.border} ${opt.lightBg} transition-colors text-start`}
    >
      <div className={`w-9 h-9 rounded-lg ${opt.color} flex items-center justify-center shrink-0`}>
        <Icon className="w-[18px] h-[18px] text-white" />
      </div>
      <div className="min-w-0">
        <p className="font-semibold text-foreground text-sm">{opt.label}</p>
        <p className="text-xs text-muted-foreground leading-relaxed mt-0.5">{opt.description}</p>
      </div>
    </motion.button>
  );
}

function SelectorContent({ onClose }: { onClose: () => void }) {
  const { user } = useAuthStore();
  const t = useT();
  const postCreationEnabled = useFeature("post_creation_enabled");
  const quickPostsEnabled = useFeature("quick_posts_enabled");
  const motionEnabled = useFeature("motion_enabled");
  const pollsEnabled = useFeature("polls_enabled");
  const chainsEnabled = useFeature("chains_enabled");
  const canAccessStudio = postCreationEnabled && motionEnabled && ["admin", "super_admin"].includes((user as any)?.role ?? "");

  const CREATE_OPTIONS = [
    ...(postCreationEnabled ? [{
      href: '/write',
      icon: FileText,
      label: t('create.post', 'Post'),
      description: t('create.postDesc', 'Share your thoughts, work, or story'),
      color: 'bg-violet-500',
      lightBg: 'bg-violet-50 dark:bg-violet-950/40',
      border: 'border-violet-200 dark:border-violet-800',
    }] : []),
    ...(postCreationEnabled && quickPostsEnabled ? [{
      href: '/sparks/new',
      icon: Zap,
      label: t('create.spark', 'Spark'),
      description: t('create.sparkDescLong', 'A quick idea or update. 280 chars max.'),
      color: 'bg-amber-500',
      lightBg: 'bg-amber-50 dark:bg-amber-950/40',
      border: 'border-amber-200 dark:border-amber-800',
    }] : []),
    ...(canAccessStudio ? [{
      href: '/motion/upload',
      icon: Film,
      label: t('create.motion', 'Motion'),
      description: t('create.motionDescLong', 'Upload and share a video'),
      color: 'bg-pink-500',
      lightBg: 'bg-pink-50 dark:bg-pink-950/40',
      border: 'border-pink-200 dark:border-pink-800',
    }] : []),
    ...(postCreationEnabled && pollsEnabled ? [{
      href: '/polls/new',
      icon: BarChart2,
      label: t('create.poll', 'Poll'),
      description: t('create.pollDescLong', 'Ask your audience a question'),
      color: 'bg-blue-500',
      lightBg: 'bg-blue-50 dark:bg-blue-950/40',
      border: 'border-blue-200 dark:border-blue-800',
    }] : []),
    ...(chainsEnabled ? [{
      href: '/chains/new',
      icon: Link2,
      label: t('create.chain', 'Chain'),
      description: t('create.chainDesc', 'Start a collaborative thread'),
      color: 'bg-emerald-500',
      lightBg: 'bg-emerald-50 dark:bg-emerald-950/40',
      border: 'border-emerald-200 dark:border-emerald-800',
    }] : []),
  ];

  return (
    <div className="p-4 space-y-2">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-bold text-foreground">{t('create.whatTitle', 'What do you want to create?')}</h2>
        <button onClick={onClose} aria-label={t('common.close', 'Close')} className="flex h-10 w-10 items-center justify-center text-muted-foreground hover:text-foreground rounded-full hover:bg-muted transition-colors">
          <X className="w-5 h-5" />
        </button>
      </div>
      {CREATE_OPTIONS.map((opt) => (
        <OptionCard key={opt.href} opt={opt} onClose={onClose} />
      ))}
    </div>
  );
}

export function CreateTypeSelector({ open, onClose }: CreateTypeSelectorProps) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
        <SheetContent side="bottom" className="rounded-t-2xl pb-6 px-0">
          <SelectorContent onClose={onClose} />
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="rounded-2xl max-w-md p-0 overflow-hidden">
        <SelectorContent onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}
