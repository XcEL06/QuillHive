import { useState, useEffect } from 'react';
import { X, Smartphone } from 'lucide-react';
import { useT } from '@/lib/i18n';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const PWA_DISMISSED_KEY = 'qh_pwa_dismissed';

function readDismissed(): boolean {
  try {
    return !!localStorage.getItem(PWA_DISMISSED_KEY);
  } catch {
    return false;
  }
}

function persistDismissed() {
  try {
    localStorage.setItem(PWA_DISMISSED_KEY, '1');
  } catch {
    /* private mode: dismissal still holds for this session via state */
  }
}

function isStandalone(): boolean {
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (window.navigator as { standalone?: boolean }).standalone === true
  );
}

/**
 * Add-to-home prompt. Dismissal is permanent (localStorage) whether the
 * user taps our close button or dismisses the browser's own install
 * dialog — no nagging on later visits. Never shows when already
 * installed/running standalone.
 */
export function PwaInstallBanner() {
  const t = useT();
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(readDismissed);

  useEffect(() => {
    if (dismissed || isStandalone()) return;
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      persistDismissed();
      setDismissed(true);
      setInstallEvent(null);
    };
    window.addEventListener('beforeinstallprompt', handler);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handler);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [dismissed]);

  if (!installEvent || dismissed) return null;

  const dismiss = () => {
    persistDismissed();
    setDismissed(true);
    setInstallEvent(null);
  };

  const handleInstall = async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    const choice = await installEvent.userChoice;
    // Accepted or dismissed in the native dialog: either way, do not
    // ask again.
    void choice;
    dismiss();
  };

  return (
    <div className="fixed bottom-24 md:bottom-4 start-4 end-4 z-50 sm:start-auto sm:end-4 sm:w-80 bg-card border border-border rounded-2xl shadow-lg p-4 flex items-center gap-3">
      <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center shrink-0">
        <Smartphone className="w-5 h-5 text-primary" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-foreground">
          {t('pwa.installTitle', 'Add QuillHive to your home screen')}
        </p>
        <p className="text-xs text-muted-foreground">
          {t('pwa.installDesc', 'Quick access, works offline')}
        </p>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={() => void handleInstall()}
          className="text-xs font-semibold text-primary hover:underline"
        >
          {t('pwa.install', 'Install')}
        </button>
        <button
          onClick={dismiss}
          aria-label={t('pwa.dismiss', 'Dismiss install prompt')}
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
