import { useState, useEffect, useRef } from 'react';
import { Timestamp } from '@/lib/postTimestamp';
import { AppLayout } from '@/components/layout/AppLayout';
import { useAuthStore } from '@/store/auth';
import { useUpdateMyProfile } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useTheme } from '@/hooks/use-theme';
import { useTextSize, TEXT_SIZES, type TextSize } from '@/hooks/use-text-size';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiFetch, apiUrl, clearStoredToken, copyTextToClipboard, getApiErrorMessage, getStoredToken, mediaUrl } from '@/lib/api';
import { uploadFile } from '@/lib/uploadFile';
import { useI18n, useT, SUPPORTED_LANGS } from '@/lib/i18n';
import { IdentityCombobox } from '@/components/settings/IdentityCombobox';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { SessionsCard } from '@/components/settings/SessionsCard';
import { WebhooksSection } from '@/components/settings/WebhooksSection';
import { CreatorToolsHub } from '@/components/settings/CreatorToolsHub';
import QRCode from 'qrcode';
import {
  bufferToBase64Url,
  humanPasskeyBrowserError,
  passkeyRpProblem,
  passkeysSupported,
  prepareRegistrationOptions,
} from '@/lib/passkey';
import { enablePushNotifications } from '@/hooks/usePushNotifications';
import { TrustBadge } from '@/components/trust/TrustBadge';
import {
  previewTrustBadge,
  type TrustAudience,
  type TrustDisplayChoice,
  type TrustVisibilityChoice,
} from '@/components/trust/trustVisibilityPreview';
import { BackButton } from '@/components/ui/BackButton';
import { useFeature } from '@/lib/features';
import {
  User, Lock, Bell, Palette, Shield, Trash2, Moon, Sun, ChevronRight, Save, Loader2, Eye, Globe, Link2,
  MessageCircle, GraduationCap, Briefcase, Plus, Pencil, X, Upload, Camera, Facebook, Linkedin,
  Twitter, Instagram, KeyRound, Smartphone, Download, AlertTriangle, CreditCard, Rocket, Coins, Copy,
  CheckCircle2, Clock, XCircle, MonitorSmartphone, VolumeX, RotateCcw, BellRing, Search, Database,
  LifeBuoy, Share2,
} from 'lucide-react';

const SECTION_IDS: Section[] = ['profile', 'account', 'security', 'privacy', 'experience', 'education', 'notifications', 'appearance', 'connectedApps', 'language', 'invites', 'support', 'warnings', 'blocked', 'billing', 'apiKeys', 'sessions', 'creatorTools', 'danger', 'muted'];
function sectionFromHash(): Section {
  if (typeof window === 'undefined') return 'account';
  const raw = window.location.hash.replace(/^#/, '');
  const aliases: Record<string, Section> = { invite: 'invites', 'invite-friends': 'invites', 'connected-apps': 'connectedApps', 'creator-tools': 'creatorTools', 'api-keys': 'apiKeys' };
  if (aliases[raw]) return aliases[raw];
  return (SECTION_IDS as string[]).includes(raw) ? (raw as Section) : 'account';
}
type Section = 'profile' | 'account' | 'security' | 'privacy' | 'experience' | 'education' | 'notifications' | 'appearance' | 'connectedApps' | 'language' | 'invites' | 'support' | 'warnings' | 'blocked' | 'billing' | 'apiKeys' | 'sessions' | 'creatorTools' | 'danger' | 'muted';

interface WorkEntry { id: number; title: string; organization: string; startYear: number; endYear?: number | null; description?: string | null; }
interface EduEntry { id: number; school: string; degree: string; field?: string | null; startYear: number; endYear?: number | null; description?: string | null; }
type NotifPrefs = Record<string, { inApp: boolean; push: boolean; email: boolean }>;
type NotifChannel = 'inApp' | 'push' | 'email';
interface NotifRegistryEntry {
  key: string;
  label: string;
  group: string;
  description?: string;
  unavailableChannels?: NotifChannel[];
  forcedChannels?: NotifChannel[];
  earningsOnly?: boolean;
}
interface QuietHoursState { enabled: boolean; start: string; end: string; timezone: string | null }

function CharCounter({ value, max }: { value: string; max: number }) {
  const over = value.length > max;
  return (
    <span className={`text-[11px] tabular-nums ${over ? 'text-destructive' : 'text-muted-foreground'}`} aria-live="polite">
      {value.length}/{max}
    </span>
  );
}

function DirtyBadge({ dirty }: { dirty: boolean }) {
  const t = useT();
  if (!dirty) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400" role="status">
      <span className="h-2 w-2 rounded-full bg-amber-500" aria-hidden />  {t("settings.unsavedChanges", "Unsaved changes")}
    </span>
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isWorkEntries(value: unknown): value is WorkEntry[] {
  return Array.isArray(value) && value.every((entry: unknown) =>
    isRecord(entry)
    && typeof entry.id === 'number'
    && typeof entry.title === 'string'
    && typeof entry.organization === 'string'
    && typeof entry.startYear === 'number');
}

function isEducationEntries(value: unknown): value is EduEntry[] {
  return Array.isArray(value) && value.every((entry: unknown) =>
    isRecord(entry)
    && typeof entry.id === 'number'
    && typeof entry.school === 'string'
    && typeof entry.degree === 'string'
    && typeof entry.startYear === 'number');
}

function isNotifPrefs(value: unknown): value is NotifPrefs {
  return isRecord(value)
    && Object.values(value).every((preference) => {
      if (!isRecord(preference)) return false;
      const channels = preference;
      return typeof channels.inApp === 'boolean'
        && typeof channels.push === 'boolean'
        && typeof channels.email === 'boolean';
    });
}

const COUNTRIES = [
  'Afghanistan','Albania','Algeria','Andorra','Angola','Argentina','Armenia','Australia','Austria',
  'Azerbaijan','Bahamas','Bahrain','Bangladesh','Barbados','Belarus','Belgium','Belize','Benin',
  'Bolivia','Bosnia and Herzegovina','Botswana','Brazil','Brunei','Bulgaria','Cambodia','Cameroon',
  'Canada','Chile','China','Colombia','Croatia','Cuba','Cyprus','Czech Republic','Denmark',
  'Dominican Republic','Ecuador','Egypt','El Salvador','Estonia','Ethiopia','Fiji','Finland','France',
  'Germany','Ghana','Greece','Guatemala','Haiti','Honduras','Hungary','Iceland','India','Indonesia',
  'Iran','Iraq','Ireland','Israel','Italy','Jamaica','Japan','Jordan','Kazakhstan','Kenya',
  'Kuwait','Kyrgyzstan','Laos','Latvia','Lebanon','Libya','Lithuania','Luxembourg','Madagascar',
  'Malaysia','Maldives','Mali','Malta','Mauritius','Mexico','Moldova','Monaco','Mongolia','Montenegro',
  'Morocco','Mozambique','Myanmar','Nepal','Netherlands','New Zealand','Nicaragua','Niger','Nigeria',
  'North Korea','Norway','Oman','Pakistan','Panama','Paraguay','Peru','Philippines','Poland',
  'Portugal','Qatar','Romania','Russia','Rwanda','Saudi Arabia','Senegal','Serbia','Singapore',
  'Slovakia','Slovenia','Somalia','South Africa','South Korea','South Sudan','Spain','Sri Lanka',
  'Sudan','Sweden','Switzerland','Syria','Taiwan','Tanzania','Thailand','Tunisia','Turkey',
  'Uganda','Ukraine','United Arab Emirates','United Kingdom','United States','Uruguay',
  'Uzbekistan','Venezuela','Vietnam','Yemen','Zambia','Zimbabwe',
];

export default function Settings() {
  usePageTitle('Settings');
  const { user, setUser, logout } = useAuthStore();
  const creatorIncomeEnabled = useFeature('creator_income_enabled');
  const passkeyEnabled = useFeature('passkey_enabled');
  const isAdmin = user?.role === 'admin' || user?.role === 'super_admin';
  const { theme, preference: themePreference, setTheme } = useTheme();
  const { textSize, setTextSize } = useTextSize();
  const handleTextSize = async (value: TextSize) => {
    // Applies + persists on this device immediately; the account save
    // carries it to other devices (re-saved on next sign-in if it fails).
    const saved = await setTextSize(value, user?.id);
    if (saved && user) setUser({ ...user, textSize: value });
    if (!saved) {
      toast({ title: t('settings.textSizeSaveFailed', 'Text size applied on this device, but could not be saved to your account yet.'), variant: 'destructive' });
    }
  };
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const token = getStoredToken();
  const [activeSection, setActiveSectionState] = useState<Section>(() => sectionFromHash());
  // Mobile is list -> detail (Facebook/LinkedIn pattern); a hash deep-link
  // (#profile, #privacy, ...) opens straight into that section's detail.
  const [mobileDetailOpen, setMobileDetailOpen] = useState(
    // Only a recognised section hash opens straight into the detail; an
    // unknown hash lands on the settings list instead of a wrong section.
    () => typeof window !== 'undefined' && window.location.hash.length > 1
      && (SECTION_IDS as string[]).includes(window.location.hash.replace(/^#/, ''))
      || (typeof window !== 'undefined' && ['invite', 'invite-friends', 'connected-apps', 'creator-tools', 'api-keys'].includes(window.location.hash.replace(/^#/, ''))),
  );
  const [settingsQuery, setSettingsQuery] = useState('');
  const setActiveSection = (section: Section) => {
    setActiveSectionState(section);
    window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}#${section}`);
  };
  const openSection = (section: Section) => { setActiveSection(section); setMobileDetailOpen(true); };
  useEffect(() => {
    const onHashChange = () => { setActiveSectionState(sectionFromHash()); setMobileDetailOpen(true); };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  const { lang: currentLang, setLang } = useI18n();
  const t = useT();
  const [language, setLanguage] = useState((user as any)?.lang || localStorage.getItem('qh_lang') || currentLang || 'en');
  useEffect(() => {
    // Keep the selector in step with the account language and with
    // changes made elsewhere (e.g. the header LanguageSwitcher).
    setLanguage((user as any)?.lang || currentLang || 'en');
  }, [(user as any)?.lang, currentLang]);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [isUploadingCover, setIsUploadingCover] = useState(false);

  const [profileForm, setProfileForm] = useState({
    username: user?.username || '',
    displayName: user?.displayName || '',
    dateOfBirth: (user as any)?.dateOfBirth || '',
    bio: user?.bio || '',
    headline: (user as any)?.headline || '',
    identityType: (user as any)?.identityType || null,
    location: user?.location || '',
    country: (user as any)?.country || '',
    website: user?.website || '',
    avatarUrl: user?.avatarUrl || '',
    coverUrl: user?.coverUrl || '',
    facebook: (user as any)?.facebook || '',
    linkedin: (user as any)?.linkedin || '',
    twitter: (user as any)?.twitter || '',
    instagram: (user as any)?.instagram || '',
  });

  // Resync the form when the signed-in user arrives/changes. Initializing
  // once from a possibly-null user left a blank form whose save either
  // failed validation or overwrote stored fields with empty strings.
  const profileFormUserIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!user || profileFormUserIdRef.current === user.id) return;
    profileFormUserIdRef.current = user.id;
    setProfileForm({
      username: user.username || '',
      displayName: user.displayName || '',
      dateOfBirth: (user as any).dateOfBirth || '',
      bio: user.bio || '',
      headline: (user as any).headline || '',
      identityType: (user as any).identityType || null,
      location: user.location || '',
      country: (user as any).country || '',
      website: user.website || '',
      avatarUrl: user.avatarUrl || '',
      coverUrl: user.coverUrl || '',
      facebook: (user as any).facebook || '',
      linkedin: (user as any).linkedin || '',
      twitter: (user as any).twitter || '',
      instagram: (user as any).instagram || '',
    });
  }, [user]);

  const [notifPrefs, setNotifPrefs] = useState<NotifPrefs | null>(null);
  const [notifRegistry, setNotifRegistry] = useState<NotifRegistryEntry[]>([]);
  const [quietHours, setQuietHours] = useState<QuietHoursState>({ enabled: false, start: '22:00', end: '07:00', timezone: null });
  const [quietHoursSaved, setQuietHoursSaved] = useState<QuietHoursState | null>(null);
  const [isSavingQuietHours, setIsSavingQuietHours] = useState(false);
  const [pushPermission, setPushPermission] = useState<string>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported',
  );
  const [isEnablingPush, setIsEnablingPush] = useState(false);
  // Shared re-authentication proof for sensitive actions in this page.
  const [reauthPassword, setReauthPassword] = useState('');
  const [reauthCode, setReauthCode] = useState('');
  const reauthBody = () => ({
    ...(reauthPassword ? { currentPassword: reauthPassword } : {}),
    ...(reauthCode ? { totpCode: reauthCode, recoveryCode: reauthCode } : {}),
  });
  const [isLoadingNotifPrefs, setIsLoadingNotifPrefs] = useState(false);
  const [notifPrefsLoadFailed, setNotifPrefsLoadFailed] = useState(false);
  const [isSavingNotifPref, setIsSavingNotifPref] = useState(false);
  const [creatorSettings, setCreatorSettings] = useState({
    emailDigestEnabled: (user as any)?.emailDigestEnabled ?? true,
    hireMeEnabled: (user as any)?.hireMeEnabled ?? false,
  });
  useEffect(() => {
    if (!user) return;
    setCreatorSettings({
      emailDigestEnabled: (user as any).emailDigestEnabled ?? true,
      hireMeEnabled: (user as any).hireMeEnabled ?? false,
    });
  }, [user?.id, (user as any)?.emailDigestEnabled, (user as any)?.hireMeEnabled]);
  const [isSavingCreatorSettings, setIsSavingCreatorSettings] = useState(false);
  const [isSavingAccountInfo, setIsSavingAccountInfo] = useState(false);
  const [passwordForm, setPasswordForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [isChangingPassword, setIsChangingPassword] = useState(false);

  const [workHistory, setWorkHistory] = useState<WorkEntry[]>([]);
  const [educationHistory, setEducationHistory] = useState<EduEntry[]>([]);
  const [isLoadingWork, setIsLoadingWork] = useState(false);
  const [isLoadingEdu, setIsLoadingEdu] = useState(false);
  const [workHistoryLoaded, setWorkHistoryLoaded] = useState(false);
  const [educationLoaded, setEducationLoaded] = useState(false);
  const [workHistoryLoadError, setWorkHistoryLoadError] = useState<string | null>(null);
  const [educationLoadError, setEducationLoadError] = useState<string | null>(null);

  // Security / 2FA state
  const [twofaStatus, setTwofaStatus] = useState<{ enabled: boolean; setupPending?: boolean; secretReadable?: boolean } | null>(null);
  const [twofaStatusLoading, setTwofaStatusLoading] = useState(true);
  const [twofaStatusLoadError, setTwofaStatusLoadError] = useState<string | null>(null);
  const [twofaSecret, setTwofaSecret] = useState<string | null>(null);
  const [twofaOtpauthUrl, setTwofaOtpauthUrl] = useState<string | null>(null);
  const [twofaQrDataUrl, setTwofaQrDataUrl] = useState<string | null>(null);
  const [twofaCode, setTwofaCode] = useState('');
  const [twofaBusy, setTwofaBusy] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [recoveryCodesRemaining, setRecoveryCodesRemaining] = useState<number | null>(null);
  const [emailChangeForm, setEmailChangeForm] = useState({ newEmail: '' });
  const [isChangingEmail, setIsChangingEmail] = useState(false);
  const [newPasswordForm, setNewPasswordForm] = useState({ newPassword: '', confirmPassword: '' });
  const [isSettingPassword, setIsSettingPassword] = useState(false);

  // Account deletion state
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteMode, setDeleteMode] = useState<'grace' | 'immediate'>('grace');
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isDeactivating, setIsDeactivating] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  // Privacy preferences (persisted via /api/users/me/privacy)
  type PrivacyPrefs = {
    profileVisibility: 'public' | 'private' | 'followers';
    trustScoreVisibility: TrustVisibilityChoice;
    trustScoreDisplay: TrustDisplayChoice;
    showEmail: boolean;
    showWebsite: boolean;
    showLocation: boolean;
    showPostsToEveryone: boolean;
    allowMessagesFromAnyone: boolean;
    showInSearch: boolean;
  };
  const [privacy, setPrivacy] = useState<PrivacyPrefs>({
    profileVisibility: 'public',
    trustScoreVisibility: 'public',
    trustScoreDisplay: 'score_level',
    showEmail: false,
    showWebsite: true,
    showLocation: true,
    showPostsToEveryone: true,
    allowMessagesFromAnyone: false,
    showInSearch: true,
  });
  const [privacyLoaded, setPrivacyLoaded] = useState(false);
  const [privacyLoading, setPrivacyLoading] = useState(false);
  const [privacyLoadFailed, setPrivacyLoadFailed] = useState(false);
  const [privacySaving, setPrivacySaving] = useState<string | null>(null);
  const [ownTrust, setOwnTrust] = useState<{ uti: number; creatorLevel: string } | null>(null);

  // Passkeys state
  type Passkey = { id: number; deviceName: string | null; createdAt: string; lastUsedAt: string | null };
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [passkeysLoading, setPasskeysLoading] = useState(false);
  const [passkeysLoadError, setPasskeysLoadError] = useState<string | null>(null);
  const [passkeyAdding, setPasskeyAdding] = useState(false);
  type ConnectedProvider = {
    provider: string; enabled: boolean; configured: boolean;
    connected: boolean; email: string | null; connectedAt: string | null;
  };
  const [connectedProviders, setConnectedProviders] = useState<ConnectedProvider[] | null>(null);
  const [connectedMeta, setConnectedMeta] = useState<{ hasPassword: boolean; passkeyCount: number; loginMethodCount: number } | null>(null);
  const [connectedLoading, setConnectedLoading] = useState(false);
  const [connectedError, setConnectedError] = useState<string | null>(null);
  const [connectedBusy, setConnectedBusy] = useState<string | null>(null);

  const fetch2faStatus = async () => {
    setTwofaStatusLoading(true);
    setTwofaStatusLoadError(null);
    try {
      const res = await apiFetch('/api/auth/2fa/status', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load two-factor authentication status.'));
      const data = await res.json() as { enabled?: unknown; recoveryCodesRemaining?: unknown; setupPending?: unknown; secretReadable?: unknown };
      if (typeof data.enabled !== 'boolean') throw new Error('The two-factor status response was invalid.');
      setTwofaStatus({
        enabled: data.enabled,
        setupPending: data.setupPending === true,
        secretReadable: data.secretReadable !== false,
      });
      setRecoveryCodesRemaining(typeof data.recoveryCodesRemaining === 'number' ? data.recoveryCodesRemaining : null);
    } catch (error) {
      setTwofaStatus(null);
      const message = error instanceof Error ? error.message : 'Could not load two-factor authentication status.';
      setTwofaStatusLoadError(message);
      toast({ title: message, variant: 'destructive' });
    } finally {
      setTwofaStatusLoading(false);
    }
  };

  const fetchPrivacy = async () => {
    setPrivacyLoading(true);
    setPrivacyLoadFailed(false);
    try {
      const res = await apiFetch('/api/users/me/privacy', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load your privacy settings.'));
      const data = await res.json() as Partial<PrivacyPrefs>;
      if (
        !data
        || typeof data.profileVisibility !== 'string'
        || !['public', 'private', 'followers'].includes(data.profileVisibility)
        || (data.trustScoreVisibility !== undefined
          && !['public', 'followers', 'mutuals', 'private'].includes(data.trustScoreVisibility))
        || (data.trustScoreDisplay !== undefined
          && !['score_level', 'level_only', 'hidden'].includes(data.trustScoreDisplay))
        || !['showEmail', 'showWebsite', 'showLocation', 'showPostsToEveryone', 'allowMessagesFromAnyone', 'showInSearch']
          .every((key) => typeof data[key as keyof PrivacyPrefs] === 'boolean')
      ) throw new Error('The privacy settings response was invalid.');
      setPrivacy((p) => ({ ...p, ...data }));
      setPrivacyLoaded(true);
      try {
        const trustRes = await apiFetch('/api/trust/me', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
        if (trustRes.ok) {
          const trustData = await trustRes.json();
          if (typeof trustData?.uti === 'number' && typeof trustData?.creatorLevel === 'string') {
            setOwnTrust({ uti: trustData.uti, creatorLevel: trustData.creatorLevel });
          }
        }
      } catch { /* preview falls back to a sample badge */ }
    } catch (error) {
      setPrivacyLoadFailed(true);
      toast({ title: error instanceof Error ? error.message : 'Could not load your privacy settings.', variant: 'destructive' });
    } finally {
      setPrivacyLoading(false);
    }
  };

  const updatePrivacy = async <K extends keyof PrivacyPrefs>(key: K, value: PrivacyPrefs[K]) => {
    const previous = privacy;
    setPrivacy((p) => ({ ...p, [key]: value }));
    setPrivacySaving(String(key));
    try {
      const res = await apiFetch('/api/users/me/privacy', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ [key]: value }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not save your privacy settings.'));
      const data = await res.json();
      setPrivacy((p) => ({ ...p, ...data }));
      toast({ title: t("settings.privacySaved", "Privacy saved"), description: t("settings.yourVisibilitySettingsAreUpTo", "Your visibility settings are up to date.") });
    } catch (error) {
      setPrivacy(previous);
      toast({ title: error instanceof Error ? error.message : t('settings.couldNotSavePrivacy'), variant: 'destructive' });
    } finally {
      setPrivacySaving(null);
    }
  };

  const fetchPasskeys = async () => {
    setPasskeysLoading(true);
    setPasskeysLoadError(null);
    try {
      const res = await apiFetch('/api/auth/passkey', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load passkeys.'));
      const data = await res.json() as { passkeys?: unknown };
      if (!Array.isArray(data.passkeys)) throw new Error('The passkey response was invalid.');
      setPasskeys(data.passkeys);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load passkeys.';
      setPasskeysLoadError(message);
      toast({ title: message, variant: 'destructive' });
    } finally {
      setPasskeysLoading(false);
    }
  };

  const addPasskey = async () => {
    if (!passkeysSupported()) {
      toast({ title: t('settings.passkeyNotSupported'), variant: 'destructive' });
      return;
    }
    setPasskeyAdding(true);
    try {
      // Adding a passkey requires re-authentication (the "Confirm it's
      // you" fields above): a stolen session alone cannot enrol one.
      // The proof is checked once, when options are issued; the
      // challenge carries that grant to /register so an authenticator
      // code cannot expire while the browser prompt is open.
      const optsRes = await apiFetch('/api/auth/passkey/registration-options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(reauthBody()),
      });
      if (!optsRes.ok) throw new Error(await getApiErrorMessage(optsRes, t('settings.couldNotAddPasskey')));
      const { challengeId, publicKeyOptions } = await optsRes.json();
      const rpProblem = passkeyRpProblem(publicKeyOptions?.rp?.id, window.location.hostname, t);
      if (rpProblem) throw new Error(rpProblem);
      let cred: any;
      try {
        cred = await navigator.credentials.create({ publicKey: prepareRegistrationOptions(publicKeyOptions) });
      } catch (browserError) {
        throw new Error(humanPasskeyBrowserError(browserError, t));
      }
      if (!cred) throw new Error(humanPasskeyBrowserError({ name: 'AbortError' }, t));
      const transports = Array.isArray(cred.response.getTransports?.())
        ? cred.response.getTransports()
        : [];
      const deviceName = `${navigator.platform || 'Device'} · ${new Date().toLocaleDateString()}`;
      const reg = await apiFetch('/api/auth/passkey/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({
          challengeId,
          credentialId: bufferToBase64Url(cred.rawId),
          attestationObject: bufferToBase64Url(cred.response.attestationObject),
          clientDataJSON: bufferToBase64Url(cred.response.clientDataJSON),
          transports,
          deviceName,
        }),
      });
      if (!reg.ok) throw new Error(await getApiErrorMessage(reg, t('settings.couldNotAddPasskey')));
      toast({ title: t('settings.passkeyAdded') });
      await fetchPasskeys();
    } catch (e: any) {
      toast({ title: t('settings.couldNotAddPasskey'), description: e?.message, variant: 'destructive' });
    } finally {
      setPasskeyAdding(false);
    }
  };

  const removePasskey = async (id: number) => {
    if (!window.confirm('Remove this passkey? You will no longer be able to sign in with it.')) return;
    try {
      const res = await apiFetch(`/api/auth/passkey/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(reauthBody()),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not remove this passkey.'));
      setPasskeys((ps) => ps.filter((p) => p.id !== id));
      toast({ title: t("settings.passkeyRemoved", "Passkey removed") });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('settings.couldNotRemovePasskey'), variant: 'destructive' });
    }
  };

  const fetchConnectedAccounts = async () => {
    setConnectedLoading(true);
    setConnectedError(null);
    try {
      const res = await apiFetch('/api/auth/oauth/accounts', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load connected accounts.'));
      const data = await res.json();
      setConnectedProviders(Array.isArray(data.providers) ? data.providers : []);
      setConnectedMeta({
        hasPassword: data.hasPassword !== false,
        passkeyCount: typeof data.passkeyCount === 'number' ? data.passkeyCount : 0,
        loginMethodCount: typeof data.loginMethodCount === 'number' ? data.loginMethodCount : 0,
      });
    } catch (error) {
      setConnectedError(error instanceof Error ? error.message : 'Could not load connected accounts.');
    } finally {
      setConnectedLoading(false);
    }
  };

  const linkProvider = async (provider: string) => {
    setConnectedBusy(provider);
    try {
      const res = await apiFetch(`/api/auth/oauth/${provider}/link-start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(reauthBody()),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error(data.error || 'Could not start linking.');
      window.location.href = data.url;
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not start linking.', variant: 'destructive' });
      setConnectedBusy(null);
    }
  };

  const unlinkProvider = async (provider: string) => {
    if (!window.confirm(t("settings.unlinkYouWillNoLongerBe", "Unlink {{v1}}? You will no longer be able to sign in with it.", { v1: provider }))) return;
    setConnectedBusy(provider);
    try {
      const res = await apiFetch(`/api/auth/oauth/${provider}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(reauthBody()),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not unlink this account.'));
      toast({ title: `${provider} unlinked` });
      await fetchConnectedAccounts();
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not unlink this account.', variant: 'destructive' });
    } finally {
      setConnectedBusy(null);
    }
  };

  const setup2fa = async () => {
    setTwofaBusy(true);
    try {
      const res = await apiFetch('/api/auth/2fa/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(reauthBody()),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.failedToStartTwoFA')));
      const data = await res.json();
      setTwofaSecret(data.secret || null);
      setTwofaOtpauthUrl(data.otpauthUrl || null);
      setTwofaCode('');
      // A QR rendering failure must not lose the secret: manual entry
      // below still works.
      try {
        setTwofaQrDataUrl(data.otpauthUrl ? await QRCode.toDataURL(data.otpauthUrl, { width: 220, margin: 1 }) : null);
      } catch {
        setTwofaQrDataUrl(null);
      }
    } catch (e: any) {
      toast({ title: e?.message || t('settings.failedToStartTwoFA'), variant: 'destructive' });
    } finally { setTwofaBusy(false); }
  };

  const enable2fa = async () => {
    if (!twofaCode || twofaCode.length !== 6) { toast({ title: t('settings.enterSixDigitCode'), variant: 'destructive' }); return; }
    setTwofaBusy(true);
    try {
      const res = await apiFetch('/api/auth/2fa/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ token: twofaCode }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.failedToEnableTwoFA')));
      const data = await res.json();
      toast({ title: t('settings.twoFaEnabled'), description: data.message });
      setTwofaSecret(null);
      setTwofaOtpauthUrl(null);
      setTwofaQrDataUrl(null);
      setTwofaCode('');
      if (Array.isArray(data.recoveryCodes)) setRecoveryCodes(data.recoveryCodes);
      fetch2faStatus();
    } catch (e: any) {
      toast({ title: e?.message || t('settings.failedToEnableTwoFA'), variant: 'destructive' });
    } finally { setTwofaBusy(false); }
  };

  const disable2fa = async () => {
    if (!twofaCode || twofaCode.length < 6) { toast({ title: t('settings.enterCodeToConfirm'), variant: 'destructive' }); return; }
    setTwofaBusy(true);
    try {
      const res = await apiFetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ token: twofaCode, recoveryCode: twofaCode }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.failedToDisableTwoFA')));
      const data = await res.json();
      toast({ title: t('settings.twoFaDisabled'), description: data.message });
      setTwofaCode('');
      setRecoveryCodes(null);
      fetch2faStatus();
    } catch (e: any) {
      toast({ title: e?.message || t('settings.failedToDisableTwoFA'), variant: 'destructive' });
    } finally { setTwofaBusy(false); }
  };

  const regenerateRecoveryCodes = async () => {
    if (!window.confirm('Generate new recovery codes? Your existing codes will stop working.')) return;
    setTwofaBusy(true);
    try {
      const res = await apiFetch('/api/auth/2fa/recovery-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(reauthBody()),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.couldNotGenerateRecoveryCodes', 'Could not generate recovery codes')));
      const data = await res.json();
      setRecoveryCodes(Array.isArray(data.recoveryCodes) ? data.recoveryCodes : null);
      fetch2faStatus();
    } catch (e: any) {
      toast({ title: e?.message || 'Could not generate recovery codes', variant: 'destructive' });
    } finally { setTwofaBusy(false); }
  };

  const handleSetPassword = async () => {
    if (newPasswordForm.newPassword !== newPasswordForm.confirmPassword) {
      toast({ title: t("settings.passwordsDoNotMatch", "New passwords do not match"), variant: 'destructive' });
      return;
    }
    setIsSettingPassword(true);
    try {
      const res = await apiFetch('/api/auth/set-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: newPasswordForm.newPassword, ...reauthBody() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Unable to set password');
      logout();
      toast({ title: t("settings.passwordSet", "Password set"), description: data.message || 'Sign in again with your new password.' });
      window.location.href = '/login';
    } catch (error: any) {
      toast({ title: error?.message || 'Unable to set password', variant: 'destructive' });
    } finally { setIsSettingPassword(false); }
  };

  const handleEmailChange = async () => {
    setIsChangingEmail(true);
    try {
      const res = await apiFetch('/api/auth/change-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newEmail: emailChangeForm.newEmail.trim(), ...reauthBody() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Unable to request email change');
      toast({ title: t("settings.confirmationSent", "Confirmation sent"), description: data.message });
      setEmailChangeForm({ newEmail: '' });
      if (user) setUser({ ...user, pendingEmail: data.pendingEmail } as any);
    } catch (error: any) {
      toast({ title: error?.message || 'Unable to request email change', variant: 'destructive' });
    } finally { setIsChangingEmail(false); }
  };

  const handleExportData = async () => {
    setIsExporting(true);
    try {
      // Export requires re-authentication; proof goes in the POST body.
      const res = await apiFetch('/api/auth/me/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(reauthBody()),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Failed to export'));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `quillhive-export-${user?.id || 'me'}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast({ title: t('settings.exportDownloaded') });
    } catch (e: any) {
      toast({ title: e?.message || t('settings.exportFailed'), variant: 'destructive' });
    } finally { setIsExporting(false); }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText !== 'DELETE') {
      toast({ title: t('settings.typeDeleteToConfirm'), variant: 'destructive' });
      return;
    }
    setIsDeletingAccount(true);
    try {
      const res = await apiFetch('/api/auth/me', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ confirm: 'DELETE', mode: deleteMode, ...reauthBody() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not delete your account. Please try again.');
      toast({ title: deleteMode === 'grace' ? 'Deletion scheduled' : 'Account deleted', description: data.message });
      clearStoredToken();
      window.location.href = '/login';
    } catch (e: any) {
      toast({ title: e?.message || t('settings.failedToDeleteAccount'), variant: 'destructive' });
      setIsDeletingAccount(false);
    }
  };

  const handleDeactivate = async () => {
    if (!window.confirm('Deactivate your account? Your profile and posts will be hidden and every session signed out. Signing back in reactivates it.')) return;
    setIsDeactivating(true);
    try {
      const res = await apiFetch('/api/auth/me/deactivate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reauthBody()),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not deactivate your account.');
      toast({ title: t("settings.accountDeactivated", "Account deactivated"), description: data.message });
      clearStoredToken();
      window.location.href = '/login';
    } catch (error: any) {
      toast({ title: error?.message || 'Could not deactivate your account.', variant: 'destructive' });
      setIsDeactivating(false);
    }
  };

  const [workDialog, setWorkDialog] = useState<{ open: boolean; editing?: WorkEntry }>({ open: false });
  const [workForm, setWorkForm] = useState({ title: '', organization: '', startYear: new Date().getFullYear(), endYear: '', description: '' });
  const [isSavingWork, setIsSavingWork] = useState(false);

  const [eduDialog, setEduDialog] = useState<{ open: boolean; editing?: EduEntry }>({ open: false });
  const [eduForm, setEduForm] = useState({ school: '', degree: '', field: '', startYear: new Date().getFullYear(), endYear: '', description: '' });
  const [isSavingEdu, setIsSavingEdu] = useState(false);

  const { mutate: updateProfile, isPending: isSaving } = useUpdateMyProfile({
    mutation: {
      onSuccess: (updatedUser) => {
        setUser(updatedUser as any);
        setProfileForm((form) => ({
          ...form,
          username: (updatedUser as any).username ?? form.username,
          displayName: (updatedUser as any).displayName ?? form.displayName,
          dateOfBirth: (updatedUser as any).dateOfBirth || '',
          bio: (updatedUser as any).bio || '',
          headline: (updatedUser as any).headline || '',
          identityType: (updatedUser as any).identityType || null,
          location: (updatedUser as any).location || '',
          country: (updatedUser as any).country || '',
          website: (updatedUser as any).website || '',
          avatarUrl: (updatedUser as any).avatarUrl || '',
          coverUrl: (updatedUser as any).coverUrl || '',
          facebook: (updatedUser as any).facebook || '',
          linkedin: (updatedUser as any).linkedin || '',
          twitter: (updatedUser as any).twitter || '',
          instagram: (updatedUser as any).instagram || '',
        }));
        queryClient.invalidateQueries({ queryKey: ['/api/auth/me'] });
        toast({ title: t('settings.profileSaved'), description: t('settings.yourChangesSaved') });
      },
      onError: (error: any) => toast({
        title: t('settings.errorSavingProfileTitle'),
        description: error?.data?.error || error?.message || t('settings.failedToSaveProfile'),
        variant: 'destructive',
      }),
    }
  });

  const handleSaveAccountInfo = async () => {
    setIsSavingAccountInfo(true);
    try {
      const username = profileForm.username.trim();
      const usernameChanged = username !== user?.username;
      const lastUsernameChangeAt = (user as any)?.lastUsernameChangeAt;
      if (usernameChanged && lastUsernameChangeAt && Date.now() - new Date(lastUsernameChangeAt).getTime() < 14 * 24 * 60 * 60 * 1000) {
        throw new Error('You can change your username once every 14 days.');
      }
      const res = await apiFetch('/api/users/me/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(usernameChanged ? { username } : {}), displayName: profileForm.displayName.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('settings.failedToSaveProfile'));
      setUser(data);
      setProfileForm((form) => ({ ...form, username: data.username, displayName: data.displayName }));
      queryClient.invalidateQueries({ queryKey: ['/api/auth/me'] });
      toast({ title: t('settings.accountSaved', 'Account information saved'), description: t('settings.yourChangesSaved') });
    } catch (error: any) {
      toast({ title: error?.message || t('settings.failedToSaveProfile'), variant: 'destructive' });
    } finally {
      setIsSavingAccountInfo(false);
    }
  };

  const resendEmailVerification = async () => {
    try {
      const res = await apiFetch('/api/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user?.email }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'Could not send a verification email.');
      toast({ title: t("settings.verificationEmailSent", "Verification email sent"), description: t("settings.checkYourInboxForAFresh", "Check your inbox for a fresh link.") });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not send a verification email.', variant: 'destructive' });
    }
  };

  const handleChangePassword = async () => {
    if (passwordForm.newPassword !== passwordForm.confirmPassword) {
      toast({ title: t('settings.passwordsDoNotMatch', 'New passwords do not match'), variant: 'destructive' });
      return;
    }
    setIsChangingPassword(true);
    try {
      const res = await apiFetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: passwordForm.currentPassword, newPassword: passwordForm.newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t('settings.passwordChangeFailed', 'Unable to change password'));
      setPasswordForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      logout();
      toast({ title: t('settings.passwordChanged', 'Password changed'), description: t('settings.signInAgain', 'Sign in again with your new password.') });
      window.location.href = '/login';
    } catch (error: any) {
      toast({ title: error?.message || t('settings.passwordChangeFailed', 'Unable to change password'), variant: 'destructive' });
    } finally {
      setIsChangingPassword(false);
    }
  };

  const fetchWorkHistory = async () => {
    setIsLoadingWork(true);
    setWorkHistoryLoadError(null);
    try {
      const res = await apiFetch('/api/users/me/work-history', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load work history.'));
      const entries = await res.json() as unknown;
      if (!isWorkEntries(entries)) throw new Error('The work history response was invalid.');
      setWorkHistory(entries);
      setWorkHistoryLoaded(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load work history.';
      setWorkHistoryLoadError(message);
      toast({ title: message, variant: 'destructive' });
    } finally { setIsLoadingWork(false); }
  };

  const fetchEducation = async () => {
    setIsLoadingEdu(true);
    setEducationLoadError(null);
    try {
      const res = await apiFetch('/api/users/me/education', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load education history.'));
      const entries = await res.json() as unknown;
      if (!isEducationEntries(entries)) throw new Error('The education response was invalid.');
      setEducationHistory(entries);
      setEducationLoaded(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load education history.';
      setEducationLoadError(message);
      toast({ title: message, variant: 'destructive' });
    } finally { setIsLoadingEdu(false); }
  };

  const loadNotifPrefs = async () => {
    if (isLoadingNotifPrefs) return;
    setIsLoadingNotifPrefs(true);
    setNotifPrefsLoadFailed(false);
    try {
      const res = await apiFetch('/api/notifications/preferences', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load notification preferences.'));
      const data = await res.json() as { preferences?: unknown; registry?: unknown; quietHours?: QuietHoursState };
      if (!isNotifPrefs(data.preferences)) {
        throw new Error('The notification preferences response was invalid.');
      }
      setNotifPrefs(data.preferences);
      if (Array.isArray(data.registry)) setNotifRegistry(data.registry as NotifRegistryEntry[]);
      if (data.quietHours) {
        const quiet = {
          enabled: Boolean(data.quietHours.enabled),
          start: data.quietHours.start || '22:00',
          end: data.quietHours.end || '07:00',
          timezone: data.quietHours.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || null,
        };
        setQuietHours(quiet);
        setQuietHoursSaved(quiet);
      }
    } catch (error) {
      setNotifPrefsLoadFailed(true);
      toast({ title: error instanceof Error ? error.message : 'Could not load notification preferences.', variant: 'destructive' });
    } finally { setIsLoadingNotifPrefs(false); }
  };

  const patchNotifPref = async (type: string, channel: 'inApp' | 'push' | 'email', value: boolean) => {
    const previous = notifPrefs?.[type] ?? { inApp: true, push: false, email: false };
    const updated = { ...previous, [channel]: value };
    setNotifPrefs(prev => prev ? { ...prev, [type]: updated } : prev);
    setIsSavingNotifPref(true);
    try {
      const res = await apiFetch('/api/notifications/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ [type]: { [channel]: value } }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not save notification preferences.'));
      const data = await res.json().catch(() => null) as { preferences?: NotifPrefs } | null;
      if (data?.preferences && isNotifPrefs(data.preferences)) setNotifPrefs(data.preferences);
      toast({ title: t("settings.notificationPreferenceSaved", "Notification preference saved") });
    } catch (error) {
      setNotifPrefs(prev => prev ? { ...prev, [type]: previous } : prev);
      toast({ title: error instanceof Error ? error.message : 'Could not save notification preferences.', variant: 'destructive' });
    } finally { setIsSavingNotifPref(false); }
  };

  const patchNotifGroup = async (keys: string[], channel: NotifChannel, value: boolean) => {
    if (!notifPrefs || keys.length === 0) return;
    const previous = notifPrefs;
    setNotifPrefs((prev) => {
      if (!prev) return prev;
      const next = { ...prev };
      for (const key of keys) next[key] = { ...(next[key] ?? { inApp: true, push: false, email: false }), [channel]: value };
      return next;
    });
    setIsSavingNotifPref(true);
    try {
      const body = Object.fromEntries(keys.map((key) => [key, { [channel]: value }]));
      const res = await apiFetch('/api/notifications/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not save notification preferences.'));
      const data = await res.json().catch(() => null) as { preferences?: NotifPrefs } | null;
      if (data?.preferences && isNotifPrefs(data.preferences)) setNotifPrefs(data.preferences);
      toast({ title: t("settings.notificationPreferencesSaved", "Notification preferences saved") });
    } catch (error) {
      setNotifPrefs(previous);
      toast({ title: error instanceof Error ? error.message : 'Could not save notification preferences.', variant: 'destructive' });
    } finally { setIsSavingNotifPref(false); }
  };

  const resetNotifPrefs = async () => {
    if (!window.confirm('Reset all notification preferences to the defaults? Quiet hours are not changed.')) return;
    setIsSavingNotifPref(true);
    try {
      const res = await apiFetch('/api/notifications/preferences/reset', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not reset notification preferences.'));
      const data = await res.json().catch(() => null) as { preferences?: NotifPrefs } | null;
      if (data?.preferences && isNotifPrefs(data.preferences)) setNotifPrefs(data.preferences);
      toast({ title: t("settings.notificationPreferencesResetToDefaults", "Notification preferences reset to defaults") });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not reset notification preferences.', variant: 'destructive' });
    } finally { setIsSavingNotifPref(false); }
  };

  const saveQuietHours = async () => {
    if (quietHours.enabled && quietHours.start === quietHours.end) {
      toast({ title: t("settings.quietHoursStartAndEndCannot", "Quiet hours start and end cannot be the same time. Pick a window, or switch quiet hours off."), variant: 'destructive' });
      return;
    }
    setIsSavingQuietHours(true);
    try {
      const res = await apiFetch('/api/notifications/quiet-hours', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(quietHours),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not save quiet hours.'));
      const data = await res.json();
      if (data.quietHours) {
        setQuietHours(data.quietHours);
        setQuietHoursSaved(data.quietHours);
      }
      toast({ title: t("settings.quietHoursSaved", "Quiet hours saved") });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not save quiet hours.', variant: 'destructive' });
    } finally { setIsSavingQuietHours(false); }
  };

  const handleEnablePush = async () => {
    if (!user) return;
    setIsEnablingPush(true);
    try {
      const result = await enablePushNotifications(user.id);
      setPushPermission(typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported');
      if (result === 'subscribed') toast({ title: t("settings.pushNotificationsEnabledOnThisDevice", "Push notifications enabled on this device") });
      else if (result === 'denied') toast({ title: t("settings.pushIsBlockedInYourBrowser", "Push is blocked in your browser settings for this site."), variant: 'destructive' });
      else if (result === 'unsupported') toast({ title: t("settings.pushNotificationsAreNotSupportedIn", "Push notifications are not supported in this browser."), variant: 'destructive' });
      else if (result === 'not-configured') toast({ title: t("settings.pushNotificationsAreNotConfiguredOn", "Push notifications are not configured on the server yet."), variant: 'destructive' });
      else toast({ title: t("settings.couldNotEnablePushNotifications", "Could not enable push notifications."), variant: 'destructive' });
    } catch {
      toast({ title: t("settings.couldNotEnablePushNotificationsPlease", "Could not enable push notifications. Please try again."), variant: 'destructive' });
    } finally { setIsEnablingPush(false); }
  };

  useEffect(() => {
    if (activeSection === 'experience') fetchWorkHistory();
    if (activeSection === 'education') fetchEducation();
    if (activeSection === 'security') {
      fetch2faStatus();
      if (passkeyEnabled) fetchPasskeys();
    }
    if (activeSection === 'privacy' && !privacyLoaded) fetchPrivacy();
    if (activeSection === 'notifications' && !notifPrefs && !isLoadingNotifPrefs) void loadNotifPrefs();
    if (activeSection === 'connectedApps' && !connectedProviders && !connectedLoading) void fetchConnectedAccounts();
    if (activeSection === 'connectedApps' && typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const connected = params.get('connected');
      const connectError = params.get('connect_error');
      if (connected || connectError) {
        if (connected) toast({ title: `${connected} connected` });
        if (connectError === 'already_linked') toast({ title: t("settings.thatAccountIsAlreadyLinkedTo", "That account is already linked to a different QuillHive user."), variant: 'destructive' });
        else if (connectError) toast({ title: t("settings.linkingDidNotFinishPleaseTry", "Linking did not finish. Please try again."), variant: 'destructive' });
        params.delete('connected');
        params.delete('connect_error');
        const query = params.toString();
        window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`);
        void fetchConnectedAccounts();
      }
    }
  }, [activeSection, passkeyEnabled]);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast({ title: t('settings.pleaseSelectImage'), variant: 'destructive' }); return; }
    if (file.size > 5 * 1024 * 1024) { toast({ title: t('settings.imageMustBeUnder5MB'), variant: 'destructive' }); return; }
    setIsUploadingAvatar(true);
    try {
      const { url } = await uploadFile(file, 'profile');
      const response = await apiFetch('/api/users/me/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ avatarUrl: url }),
      });
      const updatedUser = await response.json().catch(() => null);
      if (!response.ok) throw new Error(updatedUser?.error || 'Profile update failed');
      setProfileForm(f => ({ ...f, avatarUrl: url }));
      setUser(updatedUser as any);
      if (user?.username) {
        queryClient.setQueryData([`/api/users/${user.username}`], (previous: any) => previous ? { ...previous, user: { ...previous.user, avatarUrl: url } } : previous);
        void queryClient.invalidateQueries({ queryKey: [`/api/users/${user.username}`] });
      }
      void queryClient.invalidateQueries({ queryKey: ['/api/auth/me'] });
      toast({ title: t('settings.avatarUploaded') });
    } catch (error) { toast({ title: t('settings.uploadFailed'), description: error instanceof Error ? error.message : undefined, variant: 'destructive' }); }
    finally { setIsUploadingAvatar(false); }
  };

  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast({ title: t('settings.pleaseSelectImage'), variant: 'destructive' }); return; }
    if (file.size > 10 * 1024 * 1024) { toast({ title: t('settings.imageMustBeUnder10MB'), variant: 'destructive' }); return; }
    setIsUploadingCover(true);
    try {
      const { url } = await uploadFile(file, 'profile');
      const response = await apiFetch('/api/users/me/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coverUrl: url }),
      });
      const updatedUser = await response.json().catch(() => null);
      if (!response.ok) throw new Error(updatedUser?.error || 'Profile update failed');
      setProfileForm(f => ({ ...f, coverUrl: url }));
      setUser(updatedUser as any);
      if (user?.username) {
        queryClient.setQueryData([`/api/users/${user.username}`], (previous: any) => previous ? { ...previous, user: { ...previous.user, coverUrl: url } } : previous);
        void queryClient.invalidateQueries({ queryKey: [`/api/users/${user.username}`] });
      }
      void queryClient.invalidateQueries({ queryKey: ['/api/auth/me'] });
      toast({ title: t('settings.coverPhotoUploaded') });
    } catch (error) { toast({ title: t('settings.uploadFailed'), description: error instanceof Error ? error.message : undefined, variant: 'destructive' }); }
    finally { setIsUploadingCover(false); }
  };

  const openAddWork = () => { setWorkForm({ title: '', organization: '', startYear: new Date().getFullYear(), endYear: '', description: '' }); setWorkDialog({ open: true }); };
  const openEditWork = (entry: WorkEntry) => { setWorkForm({ title: entry.title, organization: entry.organization, startYear: entry.startYear, endYear: entry.endYear ? String(entry.endYear) : '', description: entry.description || '' }); setWorkDialog({ open: true, editing: entry }); };
  const handleSaveWork = async () => {
    if (!workForm.title.trim() || !workForm.organization.trim() || !workForm.startYear) { toast({ title: t('settings.titleOrgYearRequired'), variant: 'destructive' }); return; }
    if (workForm.startYear > new Date().getFullYear()) { toast({ title: t("settings.startYearCannotBeInThe", "Start year cannot be in the future"), variant: 'destructive' }); return; }
    if (workForm.endYear && Number(workForm.endYear) < workForm.startYear) { toast({ title: t("settings.endYearCannotBeBeforeStart", "End year cannot be before start year"), variant: 'destructive' }); return; }
    if (workForm.endYear && Number(workForm.endYear) > new Date().getFullYear()) { toast({ title: t("settings.endYearCannotBeInThe", "End year cannot be in the future, leave it blank if you still work here"), variant: 'destructive' }); return; }
    setIsSavingWork(true);
    try {
      const body = { title: workForm.title, organization: workForm.organization, startYear: Number(workForm.startYear), endYear: workForm.endYear ? Number(workForm.endYear) : null, description: workForm.description || null };
      const url = workDialog.editing ? `/api/users/me/work-history/${workDialog.editing.id}` : '/api/users/me/work-history';
      const res = await apiFetch(url, { method: workDialog.editing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not save work history.'));
      toast({ title: workDialog.editing ? t('settings.updated') : t('settings.added') });
      setWorkDialog({ open: false });
      await fetchWorkHistory();
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('settings.uploadFailed'), variant: 'destructive' }); }
    finally { setIsSavingWork(false); }
  };
  const handleDeleteWork = async (id: number) => {
    if (!window.confirm('Permanently delete this work experience?')) return;
    try {
      const res = await apiFetch(`/api/users/me/work-history/${id}`, { method: 'DELETE', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not delete work history.'));
      setWorkHistory(p => p.filter(w => w.id !== id));
      toast({ title: t('settings.deleted') });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not delete work history.', variant: 'destructive' });
    }
  };

  const openAddEdu = () => { setEduForm({ school: '', degree: '', field: '', startYear: new Date().getFullYear(), endYear: '', description: '' }); setEduDialog({ open: true }); };
  const openEditEdu = (entry: EduEntry) => { setEduForm({ school: entry.school, degree: entry.degree, field: entry.field || '', startYear: entry.startYear, endYear: entry.endYear ? String(entry.endYear) : '', description: entry.description || '' }); setEduDialog({ open: true, editing: entry }); };
  const handleSaveEdu = async () => {
    if (!eduForm.school.trim() || !eduForm.degree.trim() || !eduForm.startYear) { toast({ title: t('settings.schoolDegreeYearRequired'), variant: 'destructive' }); return; }
    if (eduForm.startYear > new Date().getFullYear()) { toast({ title: t("settings.startYearCannotBeInThe", "Start year cannot be in the future"), variant: 'destructive' }); return; }
    if (eduForm.endYear && Number(eduForm.endYear) < eduForm.startYear) { toast({ title: t("settings.endYearCannotBeBeforeStart", "End year cannot be before start year"), variant: 'destructive' }); return; }
    setIsSavingEdu(true);
    try {
      const body = { school: eduForm.school, degree: eduForm.degree, field: eduForm.field || null, startYear: Number(eduForm.startYear), endYear: eduForm.endYear ? Number(eduForm.endYear) : null, description: eduForm.description || null };
      const url = eduDialog.editing ? `/api/users/me/education/${eduDialog.editing.id}` : '/api/users/me/education';
      const res = await apiFetch(url, { method: eduDialog.editing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not save education history.'));
      toast({ title: eduDialog.editing ? t('settings.updated') : t('settings.added') });
      setEduDialog({ open: false });
      await fetchEducation();
    } catch (error) { toast({ title: error instanceof Error ? error.message : t('settings.uploadFailed'), variant: 'destructive' }); }
    finally { setIsSavingEdu(false); }
  };
  const handleDeleteEdu = async (id: number) => {
    if (!window.confirm('Permanently delete this education entry?')) return;
    try {
      const res = await apiFetch(`/api/users/me/education/${id}`, { method: 'DELETE', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not delete education history.'));
      setEducationHistory(p => p.filter(e => e.id !== id));
      toast({ title: t('settings.deleted') });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not delete education history.', variant: 'destructive' });
    }
  };

  // Settings shell (restored original grouped-nav feel, upgraded to the
  // Facebook/LinkedIn pattern): categories on the left, clean rows with a
  // description, current value and chevron, search across every section.
  // Every row opens the existing section below, no new/fake controls.
  const languageName = SUPPORTED_LANGS.find((l) => l.code === language)?.name;
  const sections: Array<{
    id: Section; icon: typeof User; label: string; description: string;
    keywords: string; value?: string; danger?: boolean;
  }> = [
    { id: 'profile', icon: User, label: t('settings.profile'), description: t("settings.photoCoverBioAndLinksPeople", "Photo, cover, bio and links people see"), keywords: 'avatar cover photo bio headline location website birthday name', value: user?.username ? `@${user.username}` : undefined },
    { id: 'account', icon: Lock, label: t('settings.account'), description: t("settings.usernameEmailAndSignInDetails", "Username, email and sign-in details"), keywords: 'username email change email display name', value: user?.email || undefined },
    { id: 'connectedApps', icon: Link2, label: t('settings.connectedApps', 'Connected Accounts'), description: t("settings.googleAndOtherAccountsLinkedTo", "Google and other accounts linked to you"), keywords: 'google oauth link unlink sign in providers' },
    { id: 'creatorTools', icon: Briefcase, label: t('settings.creatorTools', 'Creator tools'), description: t('settings.creatorToolsDesc', 'Open to work, your creator tools and webhooks'), keywords: 'hire me open to opportunities creator tools dashboard analytics trust drafts archive library sparks promotions boost ads workspace cv series profile viewers invite webhooks zapier automation discoverability' },
    { id: 'experience', icon: Briefcase, label: t('settings.workExperience'), description: t("settings.jobsAndRolesOnYourProfile", "Jobs and roles on your profile"), keywords: 'work job career history' },
    { id: 'education', icon: GraduationCap, label: t('settings.educationSection'), description: t("settings.schoolsAndQualifications", "Schools and qualifications"), keywords: 'school degree university study' },
    { id: 'invites', icon: User, label: t('settings.inviteFriends'), description: t("settings.inviteCreatorsAndTrackRewards", "Invite creators and track rewards"), keywords: 'invite creators referral rewards friends link' },
    { id: 'support', icon: LifeBuoy, label: t('nav.supportComplaints', 'Support & complaints'), description: t("settings.getHelpReportAProblemOr", "Get help, report a problem or make a complaint"), keywords: 'support help complaint contact problem report' },
    { id: 'privacy', icon: Eye, label: t('settings.privacy'), description: t("settings.whoCanSeeYouMessageYou", "Who can see you, message you and your Trust Score"), keywords: 'trust score visibility public followers mutuals private discoverable messages' },
    { id: 'blocked', icon: Eye, label: t('settings.blockedUsers'), description: t("settings.peopleYouHaveBlocked", "People you have blocked"), keywords: 'block unblock' },
    { id: 'muted', icon: VolumeX, label: t("settings.mutedUsers", "Muted users"), description: t("settings.peopleWhosePostsYouMuted", "People whose posts you muted"), keywords: 'mute unmute silence' },
    { id: 'notifications', icon: Bell, label: t('settings.notifications'), description: t("settings.inAppPushAndEmailAlerts", "In-app, push and email alerts, quiet hours"), keywords: 'push email alerts quiet hours digest mentions likes follows', value: quietHoursSaved?.enabled ? 'Quiet hours on' : undefined },
    { id: 'security', icon: KeyRound, label: t('settings.security', 'Security'), description: t("settings.passwordTwoFactorAuthenticationAndPasskeys", "Password, two-factor authentication and passkeys"), keywords: 'password 2fa two factor authenticator passkey recovery codes', value: twofaStatus ? (twofaStatus.enabled ? '2FA on' : '2FA off') : undefined },
    { id: 'sessions', icon: Smartphone, label: t('settings.groupSessions', 'Sessions'), description: t("settings.devicesSignedInToYourAccount", "Devices signed in to your account"), keywords: 'devices logged in sign out revoke' },
    { id: 'warnings', icon: AlertTriangle, label: t('settings.warnings'), description: t("settings.strikesAndAccountWarnings", "Strikes and account warnings"), keywords: 'strikes warnings moderation' },
    ...((user as { role?: string } | null)?.role === 'super_admin'
      ? [{ id: 'apiKeys' as Section, icon: KeyRound, label: t('settings.apiKeys'), description: t("settings.aPIKeysForIntegrations", "API keys for integrations"), keywords: 'api keys tokens developer' }]
      : []),
    { id: 'appearance', icon: Palette, label: t('settings.appearance'), description: t("settings.themeAndTextSize", "Theme and text size"), keywords: 'theme dark light mode system display text size font bigger smaller accessibility', value: themePreference ? themePreference[0].toUpperCase() + themePreference.slice(1) : undefined },
    { id: 'language', icon: Globe, label: t('settings.language'), description: t("settings.theLanguageQuillHiveSpeaksWithYou", "The language QuillHive speaks with you"), keywords: 'language locale translate', value: languageName },
    { id: 'billing', icon: CreditCard, label: t('settings.billingBoosts', 'Billing & Boosts'), description: creatorIncomeEnabled ? t("settings.boostsEarningsAndCreatorPayouts", "Boosts, earnings and creator payouts") : t("settings.boostsAndPaymentHistory", "Boosts and payment history"), keywords: creatorIncomeEnabled ? 'payments payout withdraw earnings balance boosts billing money' : 'payments boosts billing money' },
    { id: 'danger', icon: Trash2, label: t("settings.yourData", "Your data"), description: t("settings.exportYourDataDeactivateOrDelete", "Export your data, deactivate or delete your account"), keywords: 'export download data deactivate delete account danger', danger: true },
  ];
  const sectionGroups: Array<{ id: string; icon: typeof User; label: string; description: string; sections: Section[] }> = [
    { id: 'account', icon: User, label: t('settings.account', 'Account'), description: t("settings.yourProfileSignInAccountsAnd", "Your profile, sign-in accounts and how your work is presented."), sections: ['profile', 'account', 'connectedApps', 'creatorTools', 'experience', 'education', 'invites', 'support'] },
    { id: 'privacy', icon: Eye, label: t('settings.groupPrivacy', 'Privacy'), description: t("settings.groupPrivacyDesc", "Choose what your hive can see and how people can reach you."), sections: ['privacy', 'blocked', 'muted'] },
    { id: 'notifications', icon: Bell, label: t('settings.notifications', 'Notifications'), description: t("settings.groupNotificationsDesc", "Choose which signals are worth a tap, and where they should land."), sections: ['notifications'] },
    { id: 'security', icon: Shield, label: t('settings.groupSecurity', 'Security'), description: t("settings.groupSecurityDesc", "Keep the keys to your voice in your hands."), sections: ['security', 'sessions', 'warnings', 'apiKeys'] },
    { id: 'appearance', icon: Palette, label: t('settings.appearance', 'Appearance'), description: t("settings.howQuillHiveLooksOnThisDevice", "How QuillHive looks on this device."), sections: ['appearance'] },
    { id: 'language', icon: Globe, label: t('settings.language', 'Language'), description: t("settings.theLanguageQuillHiveSpeaksWithYou2", "The language QuillHive speaks with you."), sections: ['language'] },
    { id: 'payments', icon: CreditCard, label: t("admin.payments", "Payments"), description: creatorIncomeEnabled ? t("settings.boostsEarningsAndWhereYourPayouts", "Boosts, earnings and where your payouts go.") : t("settings.boostsAndPaymentHistory", "Boosts and payment history"), sections: ['billing'] },
    { id: 'data', icon: Database, label: t("settings.data", "Data"), description: t("settings.takeYourDataWithYouDeactivate", "Take your data with you, deactivate, or delete your QuillHive account."), sections: ['danger'] },
  ];
  const getGroupId = (section: Section) =>
    sectionGroups.find((group) => group.sections.includes(section))?.id ?? 'account';
  const activeGroup = sectionGroups.find((group) => group.id === getGroupId(activeSection)) ?? sectionGroups[0];
  const groupedSections = sections.filter((section) => activeGroup.sections.includes(section.id));
  const normalizedQuery = settingsQuery.trim().toLowerCase();
  const visibleGroups = sectionGroups
    .map((group) => ({
      ...group,
      rows: sections.filter((section) => group.sections.includes(section.id)
        && (!normalizedQuery
          || `${section.label} ${section.description} ${section.keywords} ${group.label}`.toLowerCase().includes(normalizedQuery))),
    }))
    .filter((group) => group.rows.length > 0);

  // Dirty indicators: compare editable forms against the saved user.
  const profileDirty = Boolean(user) && (
    profileForm.displayName !== (user?.displayName || '')
    || profileForm.dateOfBirth !== ((user as any)?.dateOfBirth || '')
    || profileForm.bio !== (user?.bio || '')
    || profileForm.headline !== ((user as any)?.headline || '')
    || profileForm.identityType !== ((user as any)?.identityType || null)
    || profileForm.location !== (user?.location || '')
    || profileForm.country !== ((user as any)?.country || '')
    || profileForm.website !== (user?.website || '')
    || profileForm.facebook !== ((user as any)?.facebook || '')
    || profileForm.linkedin !== ((user as any)?.linkedin || '')
    || profileForm.twitter !== ((user as any)?.twitter || '')
    || profileForm.instagram !== ((user as any)?.instagram || '')
  );
  const accountDirty = Boolean(user) && (
    profileForm.username.trim() !== (user?.username || '')
    || profileForm.displayName !== (user?.displayName || '')
  );
  const creatorDirty = creatorSettings.hireMeEnabled !== ((user as any)?.hireMeEnabled ?? false);
  const languageDirty = language !== ((user as any)?.lang || currentLang || 'en');
  const quietHoursDirty = quietHoursSaved !== null
    && JSON.stringify(quietHours) !== JSON.stringify(quietHoursSaved);
  const hasPassword = (user as any)?.hasPassword !== false;

  return (
    <AppLayout>
      <div className="max-w-6xl mx-auto px-4 md:px-0 py-4">
        <div className={mobileDetailOpen ? "hidden md:block" : undefined}><BackButton /></div>
        <h1 className="text-3xl font-serif font-bold mb-2">{t('settings.title')}</h1>
        <p className="text-sm text-muted-foreground mb-6">{t("settings.yourQuillIsYourVoiceYour", "Your quill is your voice. Your hive is where it grows.")}</p>

        <div className="flex flex-col md:flex-row gap-6 items-start">
          {/* Left settings nav: profile header, search, grouped row cards.
              On mobile this is the list; tapping a row opens the detail. */}
          <nav aria-label={t("settings.settingsSections", "Settings sections")} data-testid="settings-nav"
            className={`w-full shrink-0 md:w-72 lg:w-80 md:sticky md:top-4 md:max-h-[calc(100vh-2rem)] md:overflow-y-auto md:pe-1 ${mobileDetailOpen ? 'hidden md:block' : 'block'}`}>
            <button type="button" onClick={() => openSection('profile')} data-testid="settings-profile-header"
              className="mb-4 flex w-full items-center gap-3 rounded-2xl border border-border/60 bg-card px-4 py-3 text-start transition-colors hover:bg-muted/40">
              <Avatar className="h-12 w-12 border border-border">
                <AvatarImage src={mediaUrl(profileForm.avatarUrl)} />
                <AvatarFallback className="font-serif bg-primary/10 text-primary">{(profileForm.displayName || user?.username || 'QH').substring(0, 2).toUpperCase()}</AvatarFallback>
              </Avatar>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{profileForm.displayName || user?.displayName || user?.username || 'Your profile'}</span>
                <span className="block truncate text-sm text-muted-foreground">{user?.username ? `@${user.username}` : t("settings.viewAndEditYourProfile", "View and edit your profile")}</span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground rtl:rotate-180" />
            </button>

            <div className="relative mb-5">
              <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={settingsQuery} onChange={(e) => setSettingsQuery(e.target.value)}
                placeholder={t("settings.searchSettings", "Search settings")} aria-label={t("settings.searchSettings", "Search settings")} data-testid="settings-search"
                className="min-h-11 rounded-xl ps-9" />
            </div>

            {visibleGroups.length === 0 ? (
              <div className="rounded-2xl border border-border/60 bg-card px-4 py-6 text-center">
                <p className="text-sm text-muted-foreground">{t("settings.noSettingsMatch", "No settings match “")}{settingsQuery.trim()}”.</p>
                <Button type="button" variant="outline" className="mt-3 min-h-10 rounded-xl" onClick={() => setSettingsQuery('')}>{t("saved.clearSearch", "Clear search")}</Button>
              </div>
            ) : visibleGroups.map((group) => (
              <div key={group.id} className="mb-5">
                <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{group.label}</h2>
                <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
                  {group.rows.map((section, index) => {
                    const Icon = section.icon;
                    const isActive = activeSection === section.id;
                    return (
                      <button key={section.id} type="button" onClick={() => openSection(section.id)}
                        aria-current={isActive ? 'page' : undefined} data-testid={`settings-row-${section.id}`}
                        className={`flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-start transition-colors ${index > 0 ? 'border-t border-border/50' : ''} ${isActive ? 'bg-primary/10' : 'hover:bg-muted/40'}`}>
                        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${section.danger ? 'bg-destructive/10 text-destructive' : isActive ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'}`}>
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate text-sm font-medium ${section.danger ? 'text-destructive' : ''}`}>{section.label}</span>
                          <span className="block truncate text-xs text-muted-foreground">{section.description}</span>
                        </span>
                        {section.value && <span className="max-w-28 shrink-0 truncate text-xs text-muted-foreground">{section.value}</span>}
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/70 rtl:rotate-180" />
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          {/* Detail column: the existing section controls, unchanged. */}
          <div data-testid="settings-detail" className={`min-w-0 flex-1 ${mobileDetailOpen ? 'block' : 'hidden md:block'}`}>
            <BackButton label={t("settings.allSettings", "All settings")} onClick={() => setMobileDetailOpen(false)} className="md:hidden" />
            <header className="mb-5">
              <h2 className="text-xl font-semibold mb-1">{activeGroup.label}</h2>
              <p className="text-sm text-muted-foreground">{activeGroup.description}</p>
              {groupedSections.length > 1 && (
                <nav aria-label={`${activeGroup.label} settings`} className="flex flex-wrap gap-2 mt-4">
                  {groupedSections.map((section) => (
                    <button key={section.id} onClick={() => openSection(section.id)} aria-current={activeSection === section.id ? 'page' : undefined}
                      className={`min-h-10 rounded-lg border px-3 py-2 text-sm ${activeSection === section.id ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border/60 bg-card text-muted-foreground hover:text-foreground'}`}>
                      {section.label}
                    </button>
                  ))}
                </nav>
              )}
            </header>
            <div className="min-w-0 rounded-2xl border border-border/60 bg-card p-4 sm:p-6">

              {/* PROFILE SECTION */}
              {activeSection === 'profile' && (
                <div className="space-y-4">
                  <div><h2 className="text-xl font-semibold mb-1">{t('settings.profileSectionTitle')}</h2><p className="text-sm text-muted-foreground">{t('settings.profileSectionDesc')}</p></div>
                  <Separator />

                  {/* Photo uploads */}
                  <div className="space-y-4">
                    <h3 className="font-medium text-sm text-muted-foreground uppercase tracking-wider">{t('settings.profilePhotos')}</h3>
                    <div>
                      <Label className="mb-2 block">{t('settings.coverPhoto')}</Label>
                      <button type="button" aria-label={t("settings.changeCoverPhoto", "Change cover photo")} className="relative block w-full h-32 rounded-xl overflow-hidden bg-muted border border-border group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => coverInputRef.current?.click()}>
                        {profileForm.coverUrl ? <img src={mediaUrl(profileForm.coverUrl)} alt={t("profile.cover", "Cover")} onError={event => { event.currentTarget.onerror = null; event.currentTarget.src = `${import.meta.env.BASE_URL}images/default-cover.png`; }} className="w-full h-full object-cover" /> : <div className="w-full h-full flex items-center justify-center text-muted-foreground"><Camera className="w-8 h-8" /></div>}
                        <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                          {isUploadingCover ? <Loader2 className="w-6 h-6 text-white animate-spin" /> : <Upload className="w-6 h-6 text-white" />}
                        </span>
                      </button>
                      <input ref={coverInputRef} type="file" accept="image/*" className="hidden" onChange={handleCoverUpload} />
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="relative">
                        <Avatar className="w-20 h-20 border-2 border-border">
                          <AvatarImage src={mediaUrl(profileForm.avatarUrl)} />
                          <AvatarFallback className="text-xl font-serif bg-primary/10 text-primary">{profileForm.displayName.substring(0, 2).toUpperCase() || 'QH'}</AvatarFallback>
                        </Avatar>
                        <button type="button" aria-label={t("settings.changeAvatar", "Change avatar")} onClick={() => avatarInputRef.current?.click()} className="absolute -bottom-1 -end-1 bg-primary text-primary-foreground rounded-full p-1.5 shadow-md hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          {isUploadingAvatar ? <Loader2 className="w-3 h-3 animate-spin" /> : <Camera className="w-3 h-3" />}
                        </button>
                        <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarUpload} />
                      </div>
                      <div className="flex-1">
                        <Label className="mb-1.5 block">{t('settings.avatar')}</Label>
                        <p className="text-xs text-muted-foreground mt-1">{t('settings.avatarLimits')}</p>
                      </div>
                    </div>
                  </div>

                  <Separator />

                  {/* Basic info */}
                  <div className="space-y-4">
                    <h3 className="font-medium text-sm text-muted-foreground uppercase tracking-wider">{t('settings.basicInformation')}</h3>
                    <div>
                      <Label htmlFor="profile-date-of-birth">{t("settings.birthday", "Birthday")}</Label>
                      <Input
                        id="profile-date-of-birth"
                        type="date"
                        value={profileForm.dateOfBirth}
                        min="1900-01-01"
                        max={new Date().toISOString().slice(0, 10)}
                        onChange={event => setProfileForm(form => ({ ...form, dateOfBirth: event.target.value }))}
                        className="mt-1.5 max-w-xs rounded-xl"
                      />
                      <p className="mt-1 text-xs text-muted-foreground">{t("settings.optionalUsedOnlyToSendYou", "Optional. Used only to send you a private QuillHive birthday notification; it is never shown on your public profile.")}</p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div><div className="flex items-center justify-between gap-2"><Label htmlFor="profile-display-name">{t('settings.displayNameLabel')}</Label><CharCounter value={profileForm.displayName} max={120} /></div><Input id="profile-display-name" maxLength={120} value={profileForm.displayName} onChange={e => setProfileForm(f => ({ ...f, displayName: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.displayNamePlaceholder')} /></div>
                      <div>
                        <div className="flex items-center justify-between gap-2"><Label htmlFor="profile-headline">{t('settings.headlineLabel')}</Label><CharCounter value={profileForm.headline} max={200} /></div>
                        <Input id="profile-headline" maxLength={200} value={profileForm.headline} onChange={e => setProfileForm(f => ({ ...f, headline: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.headlinePlaceholder')} />
                        <p className="text-xs text-muted-foreground mt-1">{t('settings.headlineHint')}</p>
                      </div>
                    </div>
                    <div><div className="flex items-center justify-between gap-2"><Label htmlFor="profile-bio">{t('settings.bio')}</Label><CharCounter value={profileForm.bio} max={1000} /></div><Textarea id="profile-bio" maxLength={1000} value={profileForm.bio} onChange={e => setProfileForm(f => ({ ...f, bio: e.target.value }))} className="mt-1.5 rounded-lg resize-none" rows={3} placeholder={t('settings.bioPlaceholder')} /></div>
                    <div>
                      <Label htmlFor="profile-identity-type">{t('settings.identityLabel', 'What best describes you')}</Label>
                      <IdentityCombobox
                        id="profile-identity-type"
                        value={profileForm.identityType}
                        onChange={value => setProfileForm(f => ({ ...f, identityType: value }))}
                      />
                      <p className="mt-1 text-xs text-muted-foreground">{t('settings.identityHint', 'QuillHive is for everyone, creators, students, professionals, hobbyists and anyone with something to share. This appears on your profile.')}</p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div><div className="flex items-center justify-between gap-2"><Label htmlFor="profile-location">{t('settings.locationLabel')}</Label><CharCounter value={profileForm.location} max={120} /></div><Input id="profile-location" maxLength={120} value={profileForm.location} onChange={e => setProfileForm(f => ({ ...f, location: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.locationPlaceholder')} /></div>
                      <div>
                        <Label>{t('settings.countryLabel')}</Label>
                        <Select value={profileForm.country || 'none'} onValueChange={v => setProfileForm(f => ({ ...f, country: v === 'none' ? '' : v }))}>
                          <SelectTrigger className="mt-1.5 rounded-lg"><SelectValue placeholder={t('settings.selectCountry')} /></SelectTrigger>
                          <SelectContent className="max-h-64">
                            <SelectItem value="none">{t('settings.countryNotSpecified')}</SelectItem>
                            {COUNTRIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div><Label htmlFor="profile-website">{t('settings.websiteLabel')}</Label><Input id="profile-website" type="url" value={profileForm.website} onChange={e => setProfileForm(f => ({ ...f, website: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.websitePlaceholder')} /></div>
                  </div>

                  <Separator />

                  {/* Social links */}
                  <div className="space-y-3">
                    <h3 className="font-medium text-sm text-muted-foreground uppercase tracking-wider">{t('settings.socialLinks')}</h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {[
                        { icon: Facebook, key: 'facebook', placeholder: t("settings.facebookProfileURL", "Facebook profile URL"), color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800' },
                        { icon: Linkedin, key: 'linkedin', placeholder: t("settings.linkedInProfileURL", "LinkedIn profile URL"), color: 'text-blue-700', bg: 'bg-blue-50 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800' },
                        { icon: Twitter, key: 'twitter', placeholder: t("settings.twitterXProfileURL", "Twitter/X profile URL"), color: 'text-slate-700 dark:text-slate-300', bg: 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700' },
                        { icon: Instagram, key: 'instagram', placeholder: t("settings.instagramProfileURL", "Instagram profile URL"), color: 'text-pink-600', bg: 'bg-pink-50 dark:bg-pink-950/30 border-pink-200 dark:border-pink-800' },
                      ].map(({ icon: Icon, key, placeholder, color, bg }) => (
                        <div key={key} className="flex items-center gap-2">
                          <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${bg}`}><Icon className={`w-4 h-4 ${color}`} /></div>
                          <Input aria-label={placeholder} type="url" value={(profileForm as any)[key]} onChange={e => setProfileForm(f => ({ ...f, [key]: e.target.value }))} className="rounded-xl" placeholder={placeholder} />
                        </div>
                      ))}
                    </div>
                  </div>

                  <Separator />

                  <div className="flex flex-wrap items-center gap-3">
                    <Button onClick={() => { const { username: _username, ...profileData } = profileForm; updateProfile({ data: { ...profileData, dateOfBirth: profileForm.dateOfBirth || null } as any }); }} disabled={isSaving || !user || !profileDirty} className="rounded-xl">
                      {isSaving ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />} {t('settings.saveProfile')}
                    </Button>
                    <DirtyBadge dirty={profileDirty} />
                  </div>
                </div>
              )}

              {/* ACCOUNT SECTION */}
              {activeSection === 'account' && (
                <div className="space-y-4">
                  <div><h2 className="text-xl font-semibold mb-1">{t('settings.accountSectionTitle')}</h2><p className="text-sm text-muted-foreground">{t('settings.accountSectionDesc')}</p></div>
                  <Separator />
                  <div className="space-y-4">
                    <div>
                      <div className="flex items-center justify-between gap-2"><Label htmlFor="account-username">{t('settings.username')}</Label><CharCounter value={profileForm.username} max={32} /></div>
                      <Input id="account-username" autoComplete="username" maxLength={32} aria-describedby="account-username-hint" value={profileForm.username} onChange={e => setProfileForm(f => ({ ...f, username: e.target.value }))} className="mt-1.5 rounded-lg" />
                      <p id="account-username-hint" className="text-xs text-muted-foreground mt-1.5">
                        
                        {t("settings.use332LettersNumbersOr", "Use 3–32 letters, numbers, or underscores. Usernames are unique regardless of capitalisation, so “Alice” and “alice” cannot both exist.")} {((user as any)?.lastUsernameChangeAt && Date.now() - new Date((user as any).lastUsernameChangeAt).getTime() < 14 * 24 * 60 * 60 * 1000)
                          ? t("settings.yourNextHandleChangeIsAvailable", "Your next handle change is available {{v1}}.", { v1: new Date(new Date((user as any).lastUsernameChangeAt).getTime() + 14 * 24 * 60 * 60 * 1000).toLocaleDateString() })
                          : t("settings.youCanChangeYourHandleOnce", "You can change your handle once every 14 days.")}
                      </p>
                    </div>
                    <div><div className="flex items-center justify-between gap-2"><Label htmlFor="account-display-name">{t('settings.displayNameLabel', 'Display Name')}</Label><CharCounter value={profileForm.displayName} max={120} /></div><Input id="account-display-name" maxLength={120} value={profileForm.displayName} onChange={e => setProfileForm(f => ({ ...f, displayName: e.target.value }))} className="mt-1.5 rounded-lg" /></div>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button onClick={handleSaveAccountInfo} disabled={isSavingAccountInfo || !accountDirty} className="rounded-xl">
                        {isSavingAccountInfo ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />}  {t("settings.save", "Save changes")}
                      </Button>
                      <DirtyBadge dirty={accountDirty} />
                    </div>
                    <div className="rounded-xl border border-border/60 p-4">
                      <Label htmlFor="account-email">{t('settings.email')}</Label>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <Input id="account-email" value={user?.email ?? ''} readOnly className="min-w-0 flex-1 rounded-xl" />
                        <span className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium ${Boolean((user as any)?.emailVerified) ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'}`}>
                          {Boolean((user as any)?.emailVerified) ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                          {Boolean((user as any)?.emailVerified) ? t("settings.verified", "Verified") : t("settings.notVerified", "Not verified")}
                        </span>
                      </div>
                      {!Boolean((user as any)?.emailVerified) && (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs text-muted-foreground">{t("settings.verifyThisAddressToKeepAccount", "Verify this address to keep account recovery and important hive updates available.")}</p>
                          <Button variant="outline" size="sm" className="min-h-10 rounded-lg" onClick={() => void resendEmailVerification()}>{t("settings.resendVerification", "Resend verification")}</Button>
                        </div>
                      )}
                      {(user as any)?.pendingEmail && (
                        <p role="status" className="mt-3 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
                          
                          {t("settings.confirmationPendingFor", "Confirmation pending for")} {(user as any).pendingEmail}{t("settings.yourCurrentEmailStaysActiveUntil", ". Your current email stays active until you open the confirmation link sent there. Confirming signs out every session.")}
                        </p>
                      )}
                      <div className="mt-4 space-y-3 border-t border-border/40 pt-4">
                        <div>
                          <Label htmlFor="account-new-email">{t("settings.changeEmail", "Change email")}</Label>
                          <Input id="account-new-email" type="email" autoComplete="email" value={emailChangeForm.newEmail} onChange={e => setEmailChangeForm({ newEmail: e.target.value })} className="mt-1.5 rounded-lg" placeholder="new@example.com" />
                          <p className="mt-1 text-xs text-muted-foreground">{t("settings.weEmailAConfirmationLinkTo", "We email a confirmation link to the new address and a warning to the current one. Nothing changes until you confirm.")}</p>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div><Label htmlFor="account-reauth-password">{t("settings.currentPasswordIfYouHaveOne", "Current password (if you have one)")}</Label><Input id="account-reauth-password" type="password" autoComplete="current-password" value={reauthPassword} onChange={e => setReauthPassword(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                          <div><Label htmlFor="account-reauth-code">{t("settings.authenticatorOrRecoveryCodeIf2FA", "Authenticator or recovery code (if 2FA is on)")}</Label><Input id="account-reauth-code" autoComplete="one-time-code" value={reauthCode} onChange={e => setReauthCode(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                        </div>
                        <Button variant="outline" className="rounded-xl" disabled={isChangingEmail || !emailChangeForm.newEmail.trim()} onClick={() => void handleEmailChange()}>
                          {isChangingEmail ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : null}  {t("settings.sendConfirmationLink", "Send confirmation link")}
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeSection === 'creatorTools' && (
                <div className="space-y-6">
                  <CreatorToolsHub onInviteFriends={() => openSection('invites')} />
                  <div className="border-t border-border pt-6">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <div className="min-w-0">
                        <h3 className="font-medium">{t('settings.hireMeButton', 'Open to opportunities')}</h3>
                        <p className="mt-1 text-sm text-muted-foreground">{t('settings.hireMeButtonDesc', 'Show your profile in Find Talent when you are open to hiring or collaboration opportunities. This is not a service listing.')}</p>
                      </div>
                      <Switch
                        aria-label={t('settings.hireMeButton', 'Open to opportunities')}
                        checked={creatorSettings.hireMeEnabled}
                        onCheckedChange={(checked) => setCreatorSettings((settings) => ({ ...settings, hireMeEnabled: checked }))}
                      />
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                    <Button
                      className="rounded-xl"
                      disabled={isSavingCreatorSettings || !creatorDirty}
                      onClick={async () => {
                        setIsSavingCreatorSettings(true);
                        try {
                          const res = await apiFetch('/api/users/me/settings', {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ hireMeEnabled: creatorSettings.hireMeEnabled }),
                          });
                          const updated = await res.json();
                          if (!res.ok) throw new Error(updated.error || 'Could not save creator settings.');
                          setUser(updated as any);
                          setCreatorSettings((settings) => ({ ...settings, hireMeEnabled: updated.hireMeEnabled ?? settings.hireMeEnabled }));
                          toast({ title: t("settings.creatorSettingsSaved", "Creator settings saved") });
                        } catch (error) {
                          toast({ title: error instanceof Error ? error.message : 'Could not save creator settings.', variant: 'destructive' });
                        } finally {
                          setIsSavingCreatorSettings(false);
                        }
                      }}
                    >
                      {isSavingCreatorSettings ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />}
                      
                      {t("settings.saveCreatorSettings", "Save creator settings")}
                    </Button>
                    <DirtyBadge dirty={creatorDirty} />
                    </div>
                  </div>
                  <WebhooksSection />
                </div>
              )}

              {/* SECURITY / 2FA SECTION */}
              {activeSection === 'security' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.securitySectionTitle')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.securitySectionDesc')}</p>
                  </div>
                  <Separator />

                  <div className="rounded-xl border border-border/60 bg-muted/20 p-4 space-y-3">
                    <div>
                      <h3 className="font-medium">{t("settings.confirmItSYou", "Confirm it’s you")}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{t("settings.sensitiveChangesBelowAskForProof", "Sensitive changes below ask for proof again. Enter your current password, or an authenticator/recovery code if two-factor authentication is on. If your account has neither a password nor 2FA, your signed-in session is the only proof available, set a password or enable 2FA to strengthen it.")}</p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div><Label htmlFor="security-reauth-password">{t("settings.currentPassword2", "Current password")}</Label><Input id="security-reauth-password" type="password" autoComplete="current-password" value={reauthPassword} onChange={e => setReauthPassword(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                      <div><Label htmlFor="security-reauth-code">{t("settings.authenticatorOrRecoveryCode", "Authenticator or recovery code")}</Label><Input id="security-reauth-code" autoComplete="one-time-code" value={reauthCode} onChange={e => setReauthCode(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                    </div>
                  </div>

                  {hasPassword ? (
                  <div className="rounded-xl border border-border/60 p-4 space-y-4">
                    <div>
                      <h3 className="font-medium">{t('settings.changePassword')}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{t("settings.chooseAPasswordYouDoNot", "Choose a password you do not use elsewhere. Changing it signs out every session, including this one.")}</p>
                    </div>
                    <div className="space-y-3">
                      <div><Label htmlFor="security-current-password">{t('settings.currentPassword')}</Label><Input id="security-current-password" type="password" autoComplete="current-password" value={passwordForm.currentPassword} onChange={e => setPasswordForm(f => ({ ...f, currentPassword: e.target.value }))} className="mt-1.5 rounded-lg" /></div>
                      <div><Label htmlFor="security-new-password">{t('settings.newPassword')}</Label><Input id="security-new-password" type="password" autoComplete="new-password" value={passwordForm.newPassword} onChange={e => setPasswordForm(f => ({ ...f, newPassword: e.target.value }))} className="mt-1.5 rounded-lg" /></div>
                      <div><Label htmlFor="security-confirm-password">{t('settings.confirmNewPassword')}</Label><Input id="security-confirm-password" type="password" autoComplete="new-password" value={passwordForm.confirmPassword} onChange={e => setPasswordForm(f => ({ ...f, confirmPassword: e.target.value }))} className="mt-1.5 rounded-lg" /></div>
                    </div>
                    <Button className="rounded-xl" onClick={handleChangePassword} disabled={isChangingPassword || !passwordForm.currentPassword || passwordForm.newPassword.length < 8 || !passwordForm.confirmPassword}>
                      {isChangingPassword ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />} {t('settings.changePassword')}
                    </Button>
                  </div>
                  ) : (
                  <div className="rounded-xl border border-border/60 p-4 space-y-4">
                    <div>
                      <h3 className="font-medium">{t("settings.setAPassword", "Set a password")}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{t("settings.thisAccountWasCreatedWithGoogle", "This account was created with Google or GitHub and has no QuillHive password yet. Setting one adds another way to sign in and lets you confirm sensitive changes. It signs out every session, including this one.")}</p>
                    </div>
                    <div className="space-y-3">
                      <div><Label htmlFor="security-set-password">{t("auth.newPassword", "New password")}</Label><Input id="security-set-password" type="password" autoComplete="new-password" value={newPasswordForm.newPassword} onChange={e => setNewPasswordForm(f => ({ ...f, newPassword: e.target.value }))} className="mt-1.5 rounded-lg" /></div>
                      <div><Label htmlFor="security-set-password-confirm">{t("settings.confirmNewPassword2", "Confirm new password")}</Label><Input id="security-set-password-confirm" type="password" autoComplete="new-password" value={newPasswordForm.confirmPassword} onChange={e => setNewPasswordForm(f => ({ ...f, confirmPassword: e.target.value }))} className="mt-1.5 rounded-lg" /></div>
                    </div>
                    <Button className="rounded-xl" onClick={() => void handleSetPassword()} disabled={isSettingPassword || newPasswordForm.newPassword.length < 8 || !newPasswordForm.confirmPassword}>
                      {isSettingPassword ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <KeyRound className="w-4 h-4 me-2" />}  {t("settings.setPassword", "Set password")}
                    </Button>
                  </div>
                  )}

                  <div className="rounded-xl border border-border/60 bg-card p-4 space-y-4">
                    {twofaStatusLoading ? (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" />  {t("settings.loadingTwoFactorStatus", "Loading two-factor status…")}</div>
                    ) : twofaStatusLoadError ? (
                      <div>
                        <p role="alert" className="text-sm text-destructive">{twofaStatusLoadError}</p>
                        <Button variant="outline" className="mt-3 rounded-xl" onClick={() => void fetch2faStatus()}>{t("common.tryAgain", "Try again")}</Button>
                      </div>
                    ) : twofaStatus && <>
                    <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:gap-4">
                      <div className="flex min-w-0 items-start gap-3">
                        <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
                          <Smartphone className="w-5 h-5 text-primary" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-medium">{t('settings.authenticatorApp')}</h3>
                          <p className="text-sm text-muted-foreground">
                            {twofaStatus?.enabled ? t('settings.authenticatorEnabled') : t('settings.authenticatorSuggestion')}
                          </p>
                        </div>
                      </div>
                      <span className={`shrink-0 text-xs px-2.5 py-1 rounded-full ${twofaStatus?.enabled ? 'bg-emerald-500/10 text-emerald-600' : 'bg-muted text-muted-foreground'}`}>
                        {twofaStatus?.enabled ? t('settings.enabled') : t('settings.disabled')}
                      </span>
                    </div>

                    {twofaStatus?.secretReadable === false && (
                      <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
                        {t('settings.authenticatorSecretUnreadable', 'Authenticator codes cannot be checked right now because the server encryption key changed. Recovery codes still work. An admin needs to restore the original key, or you can disable two-factor authentication with a recovery code and set it up again.')}
                      </p>
                    )}
                    {!twofaStatus?.enabled && !twofaSecret && (
                      <div className="space-y-2">
                        {twofaStatus?.setupPending && (
                          <p className="text-sm text-muted-foreground">
                            {t('settings.authenticatorSetupPending', 'Setup was started but not finished. Start again to get a new QR code. Any earlier QR code will stop working.')}
                          </p>
                        )}
                        <Button onClick={setup2fa} disabled={twofaBusy} className="rounded-xl">
                          {twofaBusy ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <KeyRound className="w-4 h-4 me-2" />}
                          {twofaStatus?.setupPending
                            ? t('settings.restartAuthenticatorSetup', 'Start setup again')
                            : t('settings.setup2fa')}
                        </Button>
                      </div>
                    )}

                    {!twofaStatus?.enabled && twofaSecret && (
                      <div className="space-y-3 border-t border-border/40 pt-4">
                        {twofaQrDataUrl && (
                          <div>
                            <p className="text-sm font-medium">{t("settings.scanThisQRCodeWithYour", "Scan this QR code with your authenticator app")}</p>
                            <img src={twofaQrDataUrl} alt={t("settings.qRCodeForSettingUpTwo", "QR code for setting up two-factor authentication")} className="mt-2 h-[220px] w-[220px] rounded-xl border border-border bg-white p-2" />
                          </div>
                        )}
                        <div>
                          <Label htmlFor="twofa-manual-secret" className="text-xs">{t("settings.canTScanEnterThisSecret", "Can’t scan? Enter this secret manually")}</Label>
                          <div className="mt-1.5 flex gap-2">
                            <Input id="twofa-manual-secret" readOnly value={twofaSecret.replace(/(.{4})/g, '$1 ').trim()} className="rounded-xl font-mono text-xs" />
                            <Button type="button" variant="outline" className="rounded-xl" onClick={async () => { try { await navigator.clipboard.writeText(twofaSecret); toast({ title: t("settings.secretCopied", "Secret copied") }); } catch { toast({ title: t("settings.couldNotCopyTheSecret", "Could not copy the secret"), variant: 'destructive' }); } }}>
                              <Copy className="w-4 h-4 me-2" />  {t("common.copy", "Copy")}
                            </Button>
                          </div>
                        </div>
                        <div>
                          <Label htmlFor="twofa-enable-code" className="text-xs">{t('settings.enterCodeFromApp')}</Label>
                          <Input
                            id="twofa-enable-code"
                            autoComplete="one-time-code"
                            value={twofaCode}
                            onChange={e => setTwofaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            inputMode="numeric"
                            maxLength={6}
                            className="mt-1.5 rounded-lg tracking-widest text-center font-mono"
                            placeholder="123456"
                          />
                        </div>
                        <p className="text-xs text-muted-foreground">{t('settings.authenticatorClockHint', 'Codes change every 30 seconds. If a code is rejected, check that your phone time is set automatically and enter the newest code.')}</p>
                        <Button onClick={enable2fa} disabled={twofaBusy || twofaCode.length !== 6} className="rounded-xl">
                          {twofaBusy ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : null}
                          {t('settings.verifyEnable')}
                        </Button>
                      </div>
                    )}

                    {twofaStatus?.enabled && (
                      <div className="space-y-4 border-t border-border/40 pt-4">
                        <p className="text-sm text-muted-foreground">
                          
                          {t("settings.recoveryCodesRemaining", "Recovery codes remaining:")} <strong className="text-foreground">{recoveryCodesRemaining ?? '-'}</strong>{t("settings.eachCodeWorksOnceIfYou", ". Each code works once if you lose your authenticator. Enabling, disabling, or regenerating codes signs out your other sessions.")}
                        </p>
                        <Button variant="outline" onClick={() => void regenerateRecoveryCodes()} disabled={twofaBusy} className="rounded-xl">
                          {twofaBusy ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <RotateCcw className="w-4 h-4 me-2" />}
                          
                          {t("settings.generateNewRecoveryCodes", "Generate new recovery codes")}
                        </Button>
                        <div>
                          <Label htmlFor="twofa-disable-code" className="text-xs">{t("settings.enterAnAuthenticatorCodeOrA", "Enter an authenticator code or a recovery code to disable 2FA")}</Label>
                          <Input
                            id="twofa-disable-code"
                            autoComplete="one-time-code"
                            value={twofaCode}
                            onChange={e => setTwofaCode(e.target.value.slice(0, 32))}
                            className="mt-1.5 rounded-lg tracking-widest text-center font-mono"
                            placeholder={t("settings.text123456OrXXXXXXXXXXXX", "123456 or XXXX-XXXX-XXXX")}
                          />
                        </div>
                        <Button variant="destructive" onClick={disable2fa} disabled={twofaBusy || twofaCode.length < 6} className="rounded-xl">
                          {twofaBusy ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : null}
                          {t('settings.disable2fa')}
                        </Button>
                      </div>
                    )}
                    {recoveryCodes && recoveryCodes.length > 0 && (
                      <div className="space-y-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-4" role="alert">
                        <div>
                          <h4 className="font-medium">{t("settings.saveTheseRecoveryCodesNow", "Save these recovery codes now")}</h4>
                          <p className="mt-1 text-sm text-muted-foreground">{t("settings.theyAreShownOnlyOnceAnd", "They are shown only once and only their hashes are stored. Each code can be used once to sign in or confirm a sensitive change if you lose your authenticator.")}</p>
                        </div>
                        <ul className="grid grid-cols-1 gap-1.5 font-mono text-sm sm:grid-cols-2">
                          {recoveryCodes.map((code) => <li key={code} className="rounded-lg bg-background px-3 py-2">{code}</li>)}
                        </ul>
                        <div className="flex flex-wrap gap-2">
                          <Button type="button" variant="outline" className="rounded-xl" onClick={async () => { try { await navigator.clipboard.writeText(recoveryCodes.join('\n')); toast({ title: t("settings.recoveryCodesCopied", "Recovery codes copied") }); } catch { toast({ title: t("settings.couldNotCopyRecoveryCodes", "Could not copy recovery codes"), variant: 'destructive' }); } }}>
                            <Copy className="w-4 h-4 me-2" />  {t("settings.copyCodes", "Copy codes")}
                          </Button>
                          <Button type="button" variant="outline" className="rounded-xl" onClick={() => {
                            const blob = new Blob([t("settings.quillHiveRecoveryCodes", "QuillHive recovery codes {{v1}}", { v1: recoveryCodes.join('\n') })], { type: 'text/plain' });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement('a');
                            a.href = url;
                            a.download = 'quillhive-recovery-codes.txt';
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            URL.revokeObjectURL(url);
                          }}>
                            <Download className="w-4 h-4 me-2" />  {t("settings.downloadCodes", "Download codes")}
                          </Button>
                          <Button type="button" className="rounded-xl" onClick={() => setRecoveryCodes(null)}>{t("settings.iVeSavedThem", "I’ve saved them")}</Button>
                        </div>
                      </div>
                    )}
                    </>}
                  </div>

                  {!passkeyEnabled && (
                    <div className="rounded-xl border border-border/60 bg-card p-4">
                      <h3 className="font-medium">{t('settings.passkeys')}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{t('settings.passkeysTurnedOff', 'Passkeys are turned off for QuillHive right now. An admin can turn them on in Admin, Feature flags.')}</p>
                    </div>
                  )}
                  {passkeyEnabled && <div className="rounded-xl border border-border/60 bg-card p-4 space-y-4">
                    <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:gap-4">
                      <div className="flex min-w-0 items-start gap-3">
                        <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
                          <KeyRound className="w-5 h-5 text-primary" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="font-medium">{t('settings.passkeys')}</h3>
                          <p className="text-sm text-muted-foreground">{t('settings.passkeysDesc')}</p>
                        </div>
                      </div>
                      <Button onClick={addPasskey} disabled={passkeyAdding} size="sm" className="max-w-full rounded-xl gap-1.5">
                        {passkeyAdding ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                        {t('settings.addPasskey')}
                      </Button>
                    </div>
                    {passkeysLoading ? (
                      <div className="text-xs text-muted-foreground">{t('settings.passkeysLoading')}</div>
                    ) : passkeysLoadError ? (
                      <div>
                        <p role="alert" className="text-sm text-destructive">{passkeysLoadError}</p>
                        <Button variant="outline" className="mt-3 rounded-xl" onClick={() => void fetchPasskeys()}>{t("common.tryAgain", "Try again")}</Button>
                      </div>
                    ) : passkeys.length === 0 ? (
                      <p className="text-xs text-muted-foreground border-t border-border/40 pt-3">{t('settings.noPasskeys')}</p>
                    ) : (
                      <div className="space-y-2 border-t border-border/40 pt-3">
                        {passkeys.map((p) => (
                          <div key={p.id} className="flex items-center justify-between text-sm">
                            <div>
                              <p className="font-medium">{p.deviceName || t("settings.passkey", "Passkey #{{v1}}", { v1: p.id })}</p>
                              <p className="text-[11px] text-muted-foreground">
                                {t('settings.added')} <Timestamp value={p.createdAt} mode="date" />{p.lastUsedAt && <> · {t('settings.lastUsed')} <Timestamp value={p.lastUsedAt} mode="date" /></>}
                              </p>
                            </div>
                            <Button size="sm" variant="ghost" aria-label={t("settings.removePasskey", "Remove passkey {{v1}}", { v1: p.deviceName || p.id })} onClick={() => removePasskey(p.id)} className="h-10 w-10 p-0 text-destructive hover:text-destructive" data-testid={`btn-remove-passkey-${p.id}`}>
                              <X className="w-4 h-4" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>}
                </div>
              )}

              {activeSection === 'sessions' && <SessionsCard token={token} toast={toast} />}

              {/* PRIVACY SECTION */}
              {activeSection === 'privacy' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.privacySectionTitle')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.privacySectionDesc')}</p>
                  </div>
                  <Separator />
                  {!privacyLoaded ? (
                    privacyLoadFailed ? (
                      <div className="py-6">
                        <p className="text-sm text-muted-foreground">{t("settings.yourSavedPrivacyChoicesAreUnavailable", "Your saved privacy choices are unavailable right now.")}</p>
                        <Button className="mt-3 rounded-xl" variant="outline" onClick={() => void fetchPrivacy()}>{t("common.tryAgain", "Try again")}</Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> {privacyLoading ? t("settings.loadingYourPrivacySettings", "Loading your privacy settings…") : t("settings.preparingPrivacySettings", "Preparing privacy settings…")}</div>
                    )
                  ) : (
                    <div className="space-y-4">
                      <div className="max-w-lg">
                        <Label>{t('settings.profileVisibilityLabel')}</Label>
                        <Select value={privacy.profileVisibility} onValueChange={(value) => updatePrivacy('profileVisibility', value as PrivacyPrefs['profileVisibility'])}>
                          <SelectTrigger className="mt-1.5 min-h-11 rounded-xl"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="public">{t("settings.publicVisibleAcrossQuillHive", "Public: visible across QuillHive")}</SelectItem>
                            <SelectItem value="followers">{t("settings.followersVisibleToPeopleWhoFollow", "Followers: visible to people who follow you")}</SelectItem>
                            <SelectItem value="private">{t("settings.privateOnlyYouCanSeeYour", "Private: only you can see your profile")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="max-w-lg space-y-4 rounded-xl border border-border/50 px-4 py-4" data-testid="trust-visibility-settings">
                        <div>
                          <p className="text-sm font-medium">{t('settings.trustVisibilityTitle', 'Trust Score visibility')}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {t('settings.trustVisibilityDesc', 'Your Trust Score is your track record on QuillHive. Choose who can see it and how it appears. You always see your full score, and hiding it never changes your score or reach.')}
                          </p>
                        </div>
                        <div>
                          <Label>{t('settings.trustWhoCanSee', 'Who can see it')}</Label>
                          <Select
                            value={privacy.trustScoreVisibility}
                            onValueChange={(value) => updatePrivacy('trustScoreVisibility', value as TrustVisibilityChoice)}
                          >
                            <SelectTrigger className="mt-1.5 min-h-11 rounded-xl" data-testid="select-trust-visibility"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="public">{t('settings.trustVisibilityPublic', 'Everyone, including people who are not signed in')}</SelectItem>
                              <SelectItem value="followers">{t('settings.trustVisibilityFollowers', 'Followers, people who follow you')}</SelectItem>
                              <SelectItem value="mutuals">{t('settings.trustVisibilityMutuals', 'Mutuals, people you follow each other with')}</SelectItem>
                              <SelectItem value="private">{t('settings.trustVisibilityPrivate', 'Only me, nobody else')}</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <Label>{t('settings.trustWhatTheySee', 'What they see')}</Label>
                          <Select
                            value={privacy.trustScoreDisplay}
                            onValueChange={(value) => updatePrivacy('trustScoreDisplay', value as TrustDisplayChoice)}
                          >
                            <SelectTrigger className="mt-1.5 min-h-11 rounded-xl" data-testid="select-trust-display"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="score_level">{t('settings.trustDisplayScoreLevel', 'Score and level, e.g. Established Creator 62')}</SelectItem>
                              <SelectItem value="level_only">{t('settings.trustDisplayLevelOnly', 'Level only, e.g. Established Creator')}</SelectItem>
                              <SelectItem value="hidden">{t('settings.trustDisplayHidden', 'Hidden, no badge anywhere')}</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="rounded-lg bg-muted/30 px-3 py-2.5" data-testid="trust-visibility-preview">
                          <p className="mb-2 text-xs font-medium">{t('settings.trustPreviewTitle', 'Preview, what others see')}</p>
                          <div className="space-y-1.5">
                            {([
                              { audience: 'public' as TrustAudience, label: t('settings.trustPreviewPublic', 'Everyone else') },
                              { audience: 'follower' as TrustAudience, label: t('settings.trustPreviewFollower', 'A follower') },
                              { audience: 'mutual' as TrustAudience, label: t('settings.trustPreviewMutual', 'A mutual') },
                            ]).map(({ audience, label }) => {
                              const preview = previewTrustBadge(
                                privacy.trustScoreVisibility,
                                privacy.trustScoreDisplay,
                                audience,
                                ownTrust ?? { uti: 62, creatorLevel: 'established' },
                              );
                              return (
                                <div key={audience} className="flex min-h-6 items-center justify-between gap-3">
                                  <span className="text-xs text-muted-foreground">{label}</span>
                                  {preview ? (
                                    <TrustBadge badge={preview} size="sm" showNewVoice />
                                  ) : (
                                    <span className="text-xs text-muted-foreground">{t('settings.trustPreviewNothing', 'Nothing')}</span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          {!ownTrust && (
                            <p className="mt-2 text-[11px] text-muted-foreground">{t('settings.trustPreviewSample', 'Shown with a sample score.')}</p>
                          )}
                        </div>
                        {privacySaving?.startsWith('trustScore') && (
                          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('settings.trustSaving', 'Saving…')}
                          </p>
                        )}
                      </div>
                      <div className="divide-y divide-border/40 rounded-xl border border-border/50 px-4">
                        <p className="py-3 text-sm font-medium">{t("settings.profileDetails", "Profile details")}</p>
                        {([
                          { key: 'showEmail', label: t('settings.showEmailAddress'), desc: t('settings.showEmailAddressDesc') },
                          { key: 'showWebsite', label: t('settings.showWebsiteLink'), desc: t('settings.showWebsiteLinkDesc') },
                          { key: 'showLocation', label: t('settings.showLocationCountry'), desc: t('settings.showLocationCountryDesc') },
                          { key: 'showPostsToEveryone', label: t('settings.showPostsToEveryone'), desc: t('settings.showPostsToEveryoneDesc') },
                          { key: 'showInSearch', label: t('settings.showInSearchResults'), desc: t('settings.showInSearchResultsDesc') },
                          { key: 'allowMessagesFromAnyone', label: t('settings.allowMessagesFromAnyone'), desc: t('settings.allowMessagesFromAnyoneDesc') },
                        ] as const).map((item) => (
                          <div key={item.key} className="flex min-h-16 items-center justify-between gap-4 py-3">
                            <div className="min-w-0">
                              <p className="text-sm font-medium">{item.label}</p>
                              <p className="text-xs text-muted-foreground">{item.desc}</p>
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                              {privacySaving === item.key && <Loader2 className="w-3.5 h-3.5 animate-spin text-muted-foreground" />}
                              <Switch aria-label={item.label} checked={privacy[item.key]} disabled={privacySaving !== null} onCheckedChange={(value) => updatePrivacy(item.key, value)} data-testid={`switch-privacy-${item.key}`} />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <Separator />
                  <div>
                    <h3 className="text-base font-semibold mb-1">{t('settings.yourData')}</h3>
                    <p className="text-sm text-muted-foreground mb-4">
                      
                      {t("settings.downloadAJSONCopyOfYour", "Download a JSON copy of your profile, posts, comments, follows, likes, saved posts, work and education history, notifications, muted users, sessions, earnings and withdrawal requests, boosts, applications, opportunities, listings, commissions, and messages you sent. Messages other people sent you are listed without their content, because that content belongs to them. Very large sections are capped and the file names anything that was truncated. Confirm it's you first: enter your current password, or an authenticator/recovery code if two-factor authentication is on.")}
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2 mb-4">
                      <div><Label htmlFor="export-reauth-password">{t("settings.currentPassword2", "Current password")}</Label><Input id="export-reauth-password" type="password" autoComplete="current-password" value={reauthPassword} onChange={e => setReauthPassword(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                      <div><Label htmlFor="export-reauth-code">{t("settings.authenticatorOrRecoveryCode", "Authenticator or recovery code")}</Label><Input id="export-reauth-code" autoComplete="one-time-code" value={reauthCode} onChange={e => setReauthCode(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                    </div>
                    <Button
                      variant="outline"
                      className="rounded-xl gap-2"
                      onClick={async () => {
                        try {
                          const res = await apiFetch('/api/auth/me/export', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
                            body: JSON.stringify(reauthBody()),
                          });
                          if (!res.ok) throw new Error(await getApiErrorMessage(res, t("settings.exportFailed2", "Export failed ({{v1}})", { v1: res.status })));
                          const blob = await res.blob();
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          const stamp = new Date().toISOString().slice(0, 10);
                          a.download = `quillhive-data-${stamp}.json`;
                          document.body.appendChild(a);
                          a.click();
                          a.remove();
                          URL.revokeObjectURL(url);
                          toast({ title: t('settings.dataExportReady'), description: t('settings.downloadStarted') });
                        } catch (e: any) {
                          toast({ title: t('settings.couldNotExportData'), description: e?.message || t('settings.tryAgainLater'), variant: 'destructive' });
                        }
                      }}
                      data-testid="btn-export-data"
                    >
                      <Download className="w-4 h-4" />
                      {t('settings.downloadMyData')}
                    </Button>
                  </div>
                </div>
              )}

              {/* WORK EXPERIENCE */}
              {activeSection === 'experience' && (
                <div className="space-y-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div><h2 className="text-xl font-semibold mb-1">{t('settings.workExperience')}</h2><p className="text-sm text-muted-foreground">{t('settings.workExperienceDesc')}</p></div>
                    <Button size="sm" onClick={openAddWork} className="rounded-xl gap-2"><Plus className="w-4 h-4" /> {t('settings.add')}</Button>
                  </div>
                  <Separator />
                  {isLoadingWork || (!workHistoryLoaded && !workHistoryLoadError) ? (
                    <div className="space-y-3">{Array.from({ length: 3 }).map((_, i) => <div key={i} className="h-24 rounded-xl bg-muted animate-pulse" />)}</div>
                  ) : workHistoryLoadError ? (
                    <div className="py-6">
                      <p role="alert" className="text-sm text-destructive">{workHistoryLoadError}</p>
                      <Button className="mt-3 rounded-xl" variant="outline" onClick={() => void fetchWorkHistory()}>{t("common.tryAgain", "Try again")}</Button>
                    </div>
                  ) : workHistory.length === 0 ? (
                    <div className="text-center py-16 bg-muted/20 rounded-xl border border-dashed border-border">
                      <Briefcase className="w-10 h-10 text-muted-foreground mx-auto mb-3 opacity-40" />
                      <p className="text-muted-foreground font-medium">{t('settings.noWorkExperienceYet')}</p>
                      <p className="text-sm text-muted-foreground mt-1">{t('settings.addWorkExperienceHint')}</p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {workHistory.map(entry => (
                        <div key={entry.id} className="flex min-w-0 gap-4 p-4 bg-muted/20 rounded-xl border border-border/50 group">
                          <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5"><Briefcase className="w-5 h-5" /></div>
                          <div className="flex-1 min-w-0">
                            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="font-semibold">{entry.title}</p>
                                <p className="text-sm text-primary font-medium">{entry.organization}</p>
                                <p className="text-xs text-muted-foreground mt-0.5">{entry.startYear} - {entry.endYear || t('settings.present')}</p>
                              </div>
                              <div className="flex shrink-0 gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                                <Button size="sm" variant="ghost" aria-label={t("settings.edit", "Edit {{v1}}", { v1: entry.title })} onClick={() => openEditWork(entry)} className="h-10 w-10 p-0 rounded-lg"><Pencil className="w-3.5 h-3.5" /></Button>
                                <Button size="sm" variant="ghost" aria-label={t("settings.delete", "Delete {{v1}}", { v1: entry.title })} onClick={() => handleDeleteWork(entry.id)} className="h-10 w-10 p-0 rounded-lg text-destructive hover:text-destructive"><X className="w-3.5 h-3.5" /></Button>
                              </div>
                            </div>
                            {entry.description && <p className="text-sm text-muted-foreground mt-2">{entry.description}</p>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* EDUCATION */}
              {activeSection === 'education' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div><h2 className="text-xl font-semibold mb-1">{t('settings.educationSection')}</h2><p className="text-sm text-muted-foreground">{t('settings.educationSectionDesc')}</p></div>
                    <Button size="sm" onClick={openAddEdu} className="rounded-xl gap-2"><Plus className="w-4 h-4" /> {t('settings.add')}</Button>
                  </div>
                  <Separator />
                  {isLoadingEdu || (!educationLoaded && !educationLoadError) ? (
                    <div className="space-y-3">{Array.from({ length: 2 }).map((_, i) => <div key={i} className="h-24 rounded-xl bg-muted animate-pulse" />)}</div>
                  ) : educationLoadError ? (
                    <div className="py-6">
                      <p role="alert" className="text-sm text-destructive">{educationLoadError}</p>
                      <Button className="mt-3 rounded-xl" variant="outline" onClick={() => void fetchEducation()}>{t("common.tryAgain", "Try again")}</Button>
                    </div>
                  ) : educationHistory.length === 0 ? (
                    <div className="text-center py-16 bg-muted/20 rounded-xl border border-dashed border-border">
                      <GraduationCap className="w-10 h-10 text-muted-foreground mx-auto mb-3 opacity-40" />
                      <p className="text-muted-foreground font-medium">{t('settings.noEducationAddedYet')}</p>
                      <p className="text-sm text-muted-foreground mt-1">{t('settings.addEducationHint')}</p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {educationHistory.map(entry => (
                        <div key={entry.id} className="flex min-w-0 gap-4 p-4 bg-muted/20 rounded-xl border border-border/50 group">
                          <div className="w-10 h-10 rounded-xl bg-violet-100 dark:bg-violet-950/30 text-violet-600 flex items-center justify-center shrink-0 mt-0.5"><GraduationCap className="w-5 h-5" /></div>
                          <div className="flex-1 min-w-0">
                            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="font-semibold">{entry.school}</p>
                                <p className="text-sm text-primary font-medium">{entry.degree}{entry.field ? ` · ${entry.field}` : ''}</p>
                                <p className="text-xs text-muted-foreground mt-0.5">{entry.startYear} - {entry.endYear || t('settings.present')}</p>
                              </div>
                              <div className="flex shrink-0 gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                                <Button size="sm" variant="ghost" aria-label={t("settings.edit", "Edit {{v1}}", { v1: entry.school })} onClick={() => openEditEdu(entry)} className="h-10 w-10 p-0 rounded-lg"><Pencil className="w-3.5 h-3.5" /></Button>
                                <Button size="sm" variant="ghost" aria-label={t("settings.delete", "Delete {{v1}}", { v1: entry.school })} onClick={() => handleDeleteEdu(entry.id)} className="h-10 w-10 p-0 rounded-lg text-destructive hover:text-destructive"><X className="w-3.5 h-3.5" /></Button>
                              </div>
                            </div>
                            {entry.description && <p className="text-sm text-muted-foreground mt-2">{entry.description}</p>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* NOTIFICATIONS SECTION */}
              {activeSection === 'notifications' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.notificationsSection')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.notificationsSectionDesc')}</p>
                  </div>
                  <Separator />
                  {isLoadingNotifPrefs && (
                    <div className="flex items-center gap-2 text-muted-foreground py-6"><Loader2 className="w-4 h-4 animate-spin" />  {t("settings.loadingPreferences", "Loading preferences…")}</div>
                  )}
                  {!isLoadingNotifPrefs && !notifPrefs && notifPrefsLoadFailed && (
                    <div className="py-5">
                      <p className="text-sm text-muted-foreground">{t("settings.yourNotificationChoicesCouldNotBe", "Your notification choices could not be loaded. Nothing has been changed.")}</p>
                      <Button variant="outline" className="mt-3 min-h-11 rounded-xl" onClick={() => void loadNotifPrefs()}>{t("common.tryAgain", "Try again")}</Button>
                    </div>
                  )}
                  {!isLoadingNotifPrefs && notifPrefs && (() => {
                    const visibleRegistry = notifRegistry.filter((entry) => creatorIncomeEnabled || !entry.earningsOnly);
                    const groupNames = Array.from(new Set(visibleRegistry.map((entry) => entry.group)));
                    const channels: Array<{ key: NotifChannel; label: string }> = [
                      { key: 'inApp', label: t("settings.inApp", "In-app") },
                      { key: 'push', label: t("settings.push", "Push") },
                      { key: 'email', label: t("auth.email", "Email") },
                    ];
                    return (
                      <div className="space-y-4">
                        <div className="grid gap-3 md:grid-cols-2">
                          <div className="rounded-xl border border-border/60 bg-card p-4 space-y-3">
                            <div className="flex items-start gap-3">
                              <BellRing className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
                              <div className="min-w-0">
                                <h3 className="font-medium">{t("settings.pushOnThisDevice", "Push on this device")}</h3>
                                <p className="mt-1 text-sm text-muted-foreground">
                                  {pushPermission === 'granted'
                                    ? t("settings.thisBrowserHasGrantedNotificationPermission", "This browser has granted notification permission. Push choices below decide which events can use it.")
                                    : pushPermission === 'denied'
                                      ? t("settings.pushIsBlockedForQuillHiveIn", "Push is blocked for QuillHive in this browser. Allow notifications in your browser site settings, then come back.")
                                      : pushPermission === 'unsupported'
                                        ? t("settings.thisBrowserDoesNotSupportWeb", "This browser does not support web push notifications.")
                                        : t("settings.pushIsNotEnabledOnThis", "Push is not enabled on this device yet. Enabling it asks your browser for permission.")}
                                </p>
                              </div>
                            </div>
                            {pushPermission !== 'granted' && pushPermission !== 'unsupported' && (
                              <Button variant="outline" className="rounded-xl" disabled={isEnablingPush} onClick={() => void handleEnablePush()}>
                                {isEnablingPush ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <BellRing className="w-4 h-4 me-2" />}
                                
                                {t("ui.enablePushOnThisDevice", "Enable push on this device")}
                              </Button>
                            )}
                          </div>
                          <div className="rounded-xl border border-border/60 bg-card p-4 space-y-3">
                            <div className="flex items-start justify-between gap-4">
                              <div>
                                <h3 className="font-medium">{t("settings.quietHours", "Quiet hours")}</h3>
                                <p className="mt-1 text-sm text-muted-foreground">{t("settings.duringQuietHoursPushAndEmail", "During quiet hours, push and email are held and are not resent later. In-app notifications still arrive, so nothing is lost from your inbox. Account-safety and official notices are exempt.")}</p>
                              </div>
                              <Switch aria-label={t("settings.enableQuietHours", "Enable quiet hours")} checked={quietHours.enabled} onCheckedChange={(checked) => setQuietHours((q) => ({ ...q, enabled: checked, timezone: q.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || null }))} />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                              <div><Label htmlFor="quiet-hours-start">{t("settings.start", "Start")}</Label><Input id="quiet-hours-start" type="time" value={quietHours.start} onChange={(e) => setQuietHours((q) => ({ ...q, start: e.target.value }))} className="mt-1.5 rounded-lg" /></div>
                              <div><Label htmlFor="quiet-hours-end">{t("settings.end", "End")}</Label><Input id="quiet-hours-end" type="time" value={quietHours.end} onChange={(e) => setQuietHours((q) => ({ ...q, end: e.target.value }))} className="mt-1.5 rounded-lg" /></div>
                            </div>
                            <p className="text-xs text-muted-foreground">{t("settings.timezone", "Timezone:")} {quietHours.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'}{t("settings.overnightWindowsSuchAs2200", ". Overnight windows such as 22:00–07:00 are supported.")}</p>
                            <div className="flex flex-wrap items-center gap-3">
                              <Button variant="outline" className="rounded-xl" disabled={isSavingQuietHours || !quietHoursDirty} onClick={() => void saveQuietHours()}>
                                {isSavingQuietHours ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />}  {t("settings.saveQuietHours", "Save quiet hours")}
                              </Button>
                              <DirtyBadge dirty={quietHoursDirty} />
                            </div>
                          </div>
                        </div>

                        {visibleRegistry.length === 0 ? (
                          <div>
                            <p role="alert" className="text-sm text-destructive">{t("settings.notificationChoicesAreUnavailableRightNow", "Notification choices are unavailable right now. Nothing has been changed.")}</p>
                            <Button variant="outline" className="mt-3 min-h-11 rounded-xl" onClick={() => { setNotifPrefs(null); void loadNotifPrefs(); }}>{t("common.tryAgain", "Try again")}</Button>
                          </div>
                        ) : groupNames.map((groupName) => {
                          const entries = visibleRegistry.filter((entry) => entry.group === groupName);
                          return (
                            <div key={groupName}>
                              <div className="grid grid-cols-[minmax(0,1fr)_repeat(3,44px)] sm:grid-cols-[minmax(0,1fr)_repeat(3,68px)] gap-x-1 sm:gap-x-2 items-end px-1 mb-2">
                                <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{groupName}</h4>
                                {channels.map((channel) => {
                                  const eligible = entries.filter((entry) => !entry.unavailableChannels?.includes(channel.key) && !entry.forcedChannels?.includes(channel.key));
                                  const allOn = eligible.length > 0 && eligible.every((entry) => Boolean(notifPrefs[entry.key]?.[channel.key]));
                                  return (
                                    <div key={channel.key} className="flex flex-col items-center gap-1">
                                      <span className="text-[10px] text-center leading-tight text-muted-foreground">{channel.label}</span>
                                      <Switch
                                        aria-label={`${groupName}: all ${channel.label.toLowerCase()} notifications`}
                                        disabled={isSavingNotifPref || eligible.length === 0}
                                        checked={allOn}
                                        onCheckedChange={(value) => void patchNotifGroup(eligible.map((entry) => entry.key), channel.key, value)}
                                      />
                                      <span className="text-[10px] text-muted-foreground">{t("motion.all", "All")}</span>
                                    </div>
                                  );
                                })}
                              </div>
                              <div className="rounded-xl border border-border/40 divide-y divide-border/40 overflow-hidden">
                                {entries.map((entry) => {
                                  const pref = notifPrefs[entry.key] ?? { inApp: true, push: false, email: false };
                                  return (
                                    <div key={entry.key} className="grid grid-cols-[minmax(0,1fr)_repeat(3,44px)] sm:grid-cols-[minmax(0,1fr)_repeat(3,68px)] gap-x-1 sm:gap-x-2 items-center px-2 sm:px-4 py-3 hover:bg-muted/30 transition-colors">
                                      <div className="min-w-0">
                                        <span className="text-sm">{entry.label}</span>
                                        {entry.description && <p className="mt-0.5 text-xs text-muted-foreground">{entry.description}</p>}
                                      </div>
                                      {channels.map((channel) => {
                                        const unavailable = entry.unavailableChannels?.includes(channel.key);
                                        const forced = entry.forcedChannels?.includes(channel.key);
                                        return (
                                          <div key={channel.key} className="flex justify-center">
                                            <Switch
                                              aria-label={`${entry.label}: ${channel.label.toLowerCase()}${unavailable ? ' (not available)' : forced ? ' (always on)' : ''}`}
                                              title={unavailable ? t("settings.isNotAvailableForThisNotification", "{{v1}} is not available for this notification", { v1: channel.label }) : forced ? t("settings.isAlwaysOnForThisNotification", "{{v1}} is always on for this notification", { v1: channel.label }) : undefined}
                                              disabled={isSavingNotifPref || unavailable || forced}
                                              checked={forced ? true : unavailable ? false : pref[channel.key]}
                                              onCheckedChange={(value) => void patchNotifPref(entry.key, channel.key, value)}
                                            />
                                          </div>
                                        );
                                      })}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}

                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-muted/20 p-4">
                          <div>
                            <h3 className="font-medium">{t("settings.resetNotificationChoices", "Reset notification choices")}</h3>
                            <p className="mt-1 text-sm text-muted-foreground">{t("settings.restoreEveryNotificationTypeAboveTo", "Restore every notification type above to its default. Quiet hours stay as they are.")}</p>
                          </div>
                          <Button variant="outline" className="rounded-xl" disabled={isSavingNotifPref} onClick={() => void resetNotifPrefs()}>
                            <RotateCcw className="w-4 h-4 me-2" />  {t("settings.resetToDefaults", "Reset to defaults")}
                          </Button>
                        </div>
                      </div>
                    );
                  })()}
                  <Separator />
                  <div>
                    <h3 className="font-medium mb-1">{t('settings.creatorNotifications')}</h3>
                    <p className="text-xs text-muted-foreground mb-4">{t('settings.creatorNotificationsDesc')}</p>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-4 py-4 border-b border-border/40">
                        <div className="min-w-0">
                          <p className="font-medium text-sm">{t('settings.weeklyEmailDigest')}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">{t('settings.weeklyEmailDigestDesc')}</p>
                        </div>
                        <Switch
                          checked={creatorSettings.emailDigestEnabled}
                          disabled={isSavingCreatorSettings}
                          onCheckedChange={async (checked) => {
                            // Save immediately like every other notification
                            // toggle; previously this only staged local state
                            // behind a separate Save button, so toggling and
                            // leaving silently lost the change.
                            const previous = creatorSettings.emailDigestEnabled;
                            setCreatorSettings(s => ({ ...s, emailDigestEnabled: checked }));
                            setIsSavingCreatorSettings(true);
                            try {
                              const res = await apiFetch('/api/users/me/settings', {
                                method: 'PATCH',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ emailDigestEnabled: checked }),
                              });
                              if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not save notification preferences.'));
                              const updated = await res.json();
                              setUser(updated as any);
                              setCreatorSettings((settings) => ({ ...settings, emailDigestEnabled: updated.emailDigestEnabled ?? checked }));
                              toast({ title: t('settings.preferencesSaved') });
                            } catch (error) {
                              setCreatorSettings(s => ({ ...s, emailDigestEnabled: previous }));
                              toast({ title: error instanceof Error ? error.message : t('settings.errSavingPreferences'), variant: 'destructive' });
                            } finally {
                              setIsSavingCreatorSettings(false);
                            }
                          }}
                        />
                      </div>
                    </div>
                  </div>

                </div>
              )}

              {/* APPEARANCE SECTION */}
              {activeSection === 'appearance' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.appearanceSectionTitle')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.appearanceSectionDesc')}</p>
                  </div>
                  <Separator />
                  <div>
                    <h3 className="font-medium mb-2">{t('settings.themeSection')}</h3>
                    <p className="mb-4 text-sm text-muted-foreground">{t("settings.systemFollowsYourDeviceSLight", "System follows your device’s light or dark setting and updates if that changes.")}</p>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 max-w-xl" role="group" aria-label={t("settings.theme", "Theme")}>
                      {([
                        { value: 'light' as const, label: t('settings.light'), icon: Sun, previewClass: 'bg-white border-gray-200', iconClass: 'text-amber-500' },
                        { value: 'dark' as const, label: t('settings.dark'), icon: Moon, previewClass: 'bg-gray-900 border-gray-700', iconClass: 'text-violet-400' },
                        { value: 'system' as const, label: t("admin.nav.system", "System"), icon: MonitorSmartphone, previewClass: 'bg-gradient-to-r from-white to-gray-900 border-border', iconClass: 'text-primary' },
                      ]).map((option) => {
                        const Icon = option.icon;
                        const selected = themePreference === option.value;
                        return (
                          <button
                            key={option.value}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => setTheme(option.value)}
                            className={`rounded-xl border-2 p-4 flex flex-col items-center gap-3 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'}`}
                          >
                            <span className={`w-full h-16 rounded-xl border flex items-center justify-center ${option.previewClass}`}>
                              <Icon className={`w-6 h-6 ${option.iconClass}`} aria-hidden />
                            </span>
                            <span className="font-medium text-sm">{option.label}</span>
                            {option.value === 'system' && <span className="text-xs text-muted-foreground">{t("settings.currently", "Currently")} {theme}</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <Separator />
                  <div>
                    <h3 className="font-medium mb-2">{t('settings.textSize', 'Text size')}</h3>
                    <p className="mb-4 text-sm text-muted-foreground">{t('settings.textSizeDesc', 'Make text bigger or smaller everywhere in QuillHive. Saved to your account and applied on this device right away.')}</p>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 max-w-xl" role="radiogroup" aria-label={t('settings.textSize', 'Text size')}>
                      {TEXT_SIZES.map((value) => {
                        const selected = textSize === value;
                        const label = value === 'small'
                          ? t('settings.textSizeSmall', 'Small')
                          : value === 'default'
                            ? t('settings.textSizeDefault', 'Default')
                            : value === 'large'
                              ? t('settings.textSizeLarge', 'Large')
                              : t('settings.textSizeExtraLarge', 'Extra large');
                        const glyphPx = value === 'small' ? 13 : value === 'default' ? 15 : value === 'large' ? 17 : 20;
                        return (
                          <button
                            key={value}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => void handleTextSize(value)}
                            className={`flex min-h-11 flex-col items-center justify-center gap-1 rounded-xl border-2 px-2 py-3 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'}`}
                          >
                            <span aria-hidden="true" className="font-semibold leading-none" style={{ fontSize: glyphPx }}>A</span>
                            <span className="text-sm font-medium">{label}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-4 max-w-xl rounded-xl border border-border/60 bg-card p-4" aria-live="polite">
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t('settings.textSizePreview', 'Preview')}</p>
                      <p className="text-base font-semibold">{t('settings.textSizePreviewTitle', 'Your hive, your voice')}</p>
                      <p className="mt-1 text-sm text-muted-foreground">{t('settings.textSizePreviewSample', 'This is how posts, messages and menus will look at the size you picked.')}</p>
                      <p className="mt-2 text-xs text-muted-foreground">{t('settings.textSizePreviewMeta', 'Just now · 12 appreciations')}</p>
                    </div>
                  </div>
                </div>
              )}

              {/* CONNECTED APPS SECTION */}
              {activeSection === 'connectedApps' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.connectedApps', 'Connected Accounts')}</h2>
                    <p className="text-sm text-muted-foreground">{t("settings.linkGoogleOrGitHubSoYou", "Link Google or GitHub so you can sign in with them. Linking and unlinking ask you to confirm it’s you first.")}</p>
                  </div>
                  <Separator />
                  <div className="rounded-xl border border-border/60 bg-muted/20 p-4 space-y-3">
                    <div>
                      <h3 className="font-medium">{t("settings.confirmItSYou", "Confirm it’s you")}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{t("settings.enterYourCurrentPasswordOrAn", "Enter your current password, or an authenticator/recovery code if two-factor authentication is on. If your account has neither, your signed-in session is the only proof available.")}</p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div><Label htmlFor="connected-reauth-password">{t("settings.currentPassword2", "Current password")}</Label><Input id="connected-reauth-password" type="password" autoComplete="current-password" value={reauthPassword} onChange={e => setReauthPassword(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                      <div><Label htmlFor="connected-reauth-code">{t("settings.authenticatorOrRecoveryCode", "Authenticator or recovery code")}</Label><Input id="connected-reauth-code" autoComplete="one-time-code" value={reauthCode} onChange={e => setReauthCode(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                    </div>
                  </div>
                  {connectedLoading && !connectedProviders ? (
                    <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" />  {t("settings.loadingConnectedAccounts", "Loading connected accounts…")}</div>
                  ) : connectedError ? (
                    <div className="py-6">
                      <p role="alert" className="text-sm text-destructive">{connectedError}</p>
                      <Button variant="outline" className="mt-3 rounded-xl" onClick={() => void fetchConnectedAccounts()}>{t("common.tryAgain", "Try again")}</Button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {(connectedProviders ?? []).length === 0 && (
                        <div>
                          <p className="text-sm text-muted-foreground">{t("settings.noConnectedAccountProvidersAreAvailable", "No connected-account providers are available right now.")}</p>
                          <Button variant="outline" className="mt-3 min-h-11 rounded-xl" onClick={() => void fetchConnectedAccounts()}>{t("common.tryAgain", "Try again")}</Button>
                        </div>
                      )}
                      {(connectedProviders ?? []).map((provider) => {
                        const label = provider.provider === 'google' ? 'Google' : provider.provider === 'github' ? 'GitHub' : provider.provider;
                        const isLastLoginMethod = provider.connected && (connectedMeta?.loginMethodCount ?? 0) <= 1;
                        const unavailable = !provider.enabled || !provider.configured;
                        return (
                          <div key={provider.provider} className="flex flex-col gap-4 rounded-xl border border-border/60 bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
                            <div className="flex min-w-0 items-start gap-3">
                              <div className="w-10 h-10 shrink-0 rounded-xl bg-primary/10 flex items-center justify-center">
                                <Link2 className="w-5 h-5 text-primary" aria-hidden />
                              </div>
                              <div className="min-w-0">
                                <h3 className="font-medium">{label}</h3>
                                <p className="mt-1 text-sm text-muted-foreground">
                                  {provider.connected
                                    ? <>{t("settings.connected", "Connected")}{provider.email ? <> as <span className="break-all">{provider.email}</span></> : ''}{provider.connectedAt ? <> since {new Date(provider.connectedAt).toLocaleDateString()}</> : ''}.</>
                                    : unavailable
                                      ? t("settings.signInIsNotAvailableRight", "{{v1}} sign-in is not available right now.", { v1: label })
                                      : t("settings.notConnectedLinkToSignIn", "Not connected. Link {{v1}} to sign in with it.", { v1: label })}
                                </p>
                                {isLastLoginMethod && (
                                  <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">{t("settings.thisIsYourOnlyWayTo", "This is your only way to sign in, so it can’t be unlinked yet. Set a password in Security or add a passkey first.")}</p>
                                )}
                              </div>
                            </div>
                            {provider.connected ? (
                              <Button variant="outline" className="rounded-xl" disabled={connectedBusy === provider.provider || isLastLoginMethod} onClick={() => void unlinkProvider(provider.provider)}>
                                {connectedBusy === provider.provider ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : null}
                                
                                {t("settings.unlink", "Unlink")} {label}
                              </Button>
                            ) : (
                              <Button className="rounded-xl" disabled={connectedBusy === provider.provider || unavailable} onClick={() => void linkProvider(provider.provider)}>
                                {connectedBusy === provider.provider ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Link2 className="w-4 h-4 me-2" />}
                                
                                {t("settings.link", "Link")} {label}
                              </Button>
                            )}
                          </div>
                        );
                      })}
                      {connectedMeta && (
                        <p className="text-xs text-muted-foreground">
                          
                          {t("settings.signInMethodsOnThisAccount", "Sign-in methods on this account:")} {connectedMeta.loginMethodCount} ({connectedMeta.hasPassword ? 'password' : t("settings.noPassword", "no password")}, {connectedMeta.passkeyCount} passkey{connectedMeta.passkeyCount === 1 ? '' : 's'}{t("settings.plusAnyConnectedAccountsAbove", ", plus any connected accounts above).")}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {activeSection === 'language' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.language')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.languageDesc', 'Choose the language QuillHive uses for your account')}</p>
                  </div>
                  <Separator />
                  <div className="max-w-sm space-y-3">
                    <Label>{t('settings.preferredLanguage', 'Preferred language')}</Label>
                    <Select value={language} onValueChange={setLanguage}>
                      <SelectTrigger className="rounded-xl h-12" aria-label={t('settings.preferredLanguage', 'Preferred language')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SUPPORTED_LANGS.map(l => (
                          <SelectItem key={l.code} value={l.code}>{l.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">{t('settings.languageHint', 'Arabic enables right-to-left layout support. Changes apply immediately after saving.')}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                  <Button className="rounded-xl" disabled={!languageDirty} onClick={async () => {
                    try {
                      // Applies immediately (re-renders keyed UI, sets
                      // dir/lang + localStorage) and PUTs to
                      // /api/user/language; rejects if the sync fails so
                      // the error toast below fires instead of a silent
                      // local-only change.
                      await setLang(language, true);
                      if (user) setUser({ ...user, lang: language } as any);
                      toast({ title: t('settings.languageSaved', 'Language saved'), description: t('settings.languageSavedDesc', 'Your preference is synced and UI updated.') });
                    } catch (error) {
                      toast({ title: error instanceof Error ? error.message : t('settings.errSavingPreferences'), variant: 'destructive' });
                    }
                  }}>
                    <Save className="w-4 h-4 me-2" /> {t('settings.saveLanguage', 'Save Language')}
                  </Button>
                  <DirtyBadge dirty={languageDirty} />
                  </div>
                </div>
              )}

              {/* INVITE FRIENDS */}
              {activeSection === 'invites' && <InvitesSection />}

              {activeSection === 'support' && (
                <div className="space-y-3 rounded-xl border border-border/60 p-4">
                  <p className="text-sm font-medium">{t('nav.supportComplaints', 'Support & complaints')}</p>
                  <p className="text-sm text-muted-foreground">{t("settings.tellUsWhatWentWrongAnd", "Tell us what went wrong and we will reply to your account email. Your account details are attached automatically.")}</p>
                  <a href="/support" className="inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground">{t("settings.openSupport", "Open Support")}</a>
                </div>
              )}

              {/* STRIKES & WARNINGS */}
              {activeSection === 'warnings' && <WarningsSection />}

              {/* BLOCKED USERS SECTION */}
              {activeSection === 'blocked' && <BlockedSection />}

              {activeSection === 'muted' && <MutedSection />}

              {/* BILLING & BOOSTS */}
              {activeSection === 'billing' && <BillingSection />}

              {/* API KEYS */}
              {activeSection === 'apiKeys' && user?.role === 'super_admin' && <ApiKeysSection />}
              {activeSection === 'apiKeys' && user?.role !== 'super_admin' && (
                <div className="space-y-3">
                  <h2 className="text-xl font-semibold">{t('settings.apiKeys')}</h2>
                  <p className="text-sm text-muted-foreground">{t("settings.aPIKeysAreCurrentlySuperAdmin", "API keys are currently managed by the QuillHive team only, so there is nothing to manage here for your account. For your own integrations, use Webhooks under Creator tools.")}</p>
                  <Button variant="outline" className="min-h-11 rounded-xl" onClick={() => openSection('creatorTools')}>{t("settings.openCreatorTools", "Open Creator tools")}</Button>
                </div>
              )}

              {/* DANGER ZONE */}
              {activeSection === 'danger' && (
                <div className="space-y-4">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t("settings.yourDataDeactivationAndDeletion", "Your data, deactivation and deletion")}</h2>
                    <p className="text-sm text-muted-foreground">{t("settings.downloadYourDataFirstIfYou", "Download your data first if you want a copy. Deactivation is reversible; deletion is not once the grace period ends or you choose immediate deletion.")}</p>
                  </div>
                  <Separator />

                  <div className="rounded-xl border border-border/60 bg-card p-4">
                    <div className="flex items-start gap-3 mb-4">
                      <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
                        <Download className="w-5 h-5 text-primary" aria-hidden />
                      </div>
                      <div>
                        <h3 className="font-medium">{t('settings.downloadYourData')}</h3>
                        <p className="text-sm text-muted-foreground">{t("settings.aJSONCopyOfYourProfile", "A JSON copy of your profile, content, follows, likes, saved posts, history, notifications, muted users, sessions, earnings, boosts, applications, listings, commissions, and messages you sent. Messages other people sent you are listed without their content. Very large sections are capped and the file names anything truncated.")}</p>
                      </div>
                    </div>
                    <Button onClick={handleExportData} disabled={isExporting} variant="outline" className="rounded-xl">
                      {isExporting ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Download className="w-4 h-4 me-2" />}
                      {t('settings.exportMyData')}
                    </Button>
                  </div>

                  <div className="rounded-xl border border-border/60 bg-muted/20 p-4 space-y-3">
                    <div>
                      <h3 className="font-medium">{t("settings.confirmItSYou", "Confirm it’s you")}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{t("settings.deactivationAndDeletionAskForProof", "Deactivation and deletion ask for proof again. Enter your current password, or an authenticator/recovery code if two-factor authentication is on. If your account has neither, your signed-in session is the only proof available.")}</p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div><Label htmlFor="danger-reauth-password">{t("settings.currentPassword2", "Current password")}</Label><Input id="danger-reauth-password" type="password" autoComplete="current-password" value={reauthPassword} onChange={e => setReauthPassword(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                      <div><Label htmlFor="danger-reauth-code">{t("settings.authenticatorOrRecoveryCode", "Authenticator or recovery code")}</Label><Input id="danger-reauth-code" autoComplete="one-time-code" value={reauthCode} onChange={e => setReauthCode(e.target.value)} className="mt-1.5 rounded-lg" /></div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-border/60 bg-card p-4 space-y-4">
                    <div>
                      <h3 className="font-medium">{t("settings.deactivateAccount", "Deactivate account")}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">{t("settings.yourProfileAndPostsAreHidden", "Your profile and posts are hidden and every session is signed out. Nothing is deleted. Signing back in reactivates your account.")}</p>
                    </div>
                    <Button variant="outline" className="rounded-xl" disabled={isDeactivating} onClick={() => void handleDeactivate()}>
                      {isDeactivating ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Eye className="w-4 h-4 me-2" />}
                      
                      {t("settings.deactivateMyAccount", "Deactivate my account")}
                    </Button>
                  </div>

                  <div className="bg-destructive/5 border border-destructive/20 rounded-xl p-4 space-y-4">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-destructive/10 flex items-center justify-center">
                        <AlertTriangle className="w-5 h-5 text-destructive" aria-hidden />
                      </div>
                      <div>
                        <h3 className="font-semibold text-destructive">{t('settings.deleteAccount')}</h3>
                        <p className="text-sm text-muted-foreground">
                          
                          {t("settings.deletionRemovesYourContentAndScrubs", "Deletion removes your content and scrubs your identity, credentials, connected accounts, passkeys, API keys, push subscriptions, follows, likes, saved posts, notifications, mutes, and profile history, and revokes every session. Payment, moderation, support, and message records that must be kept for accounting or safety may remain in anonymised form. Messages other people received cannot be erased from their accounts by deleting yours.")}
                        </p>
                      </div>
                    </div>
                    <fieldset className="space-y-2">
                      <legend className="text-sm font-medium">{t("settings.chooseWhenDeletionHappens", "Choose when deletion happens")}</legend>
                      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border/60 bg-background p-3">
                        <input type="radio" name="delete-mode" value="grace" checked={deleteMode === 'grace'} onChange={() => setDeleteMode('grace')} className="mt-1" />
                        <span>
                          <span className="block text-sm font-medium">{t("settings.deleteAfter30DaysRecommended", "Delete after 30 days (recommended)")}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">{t("settings.yourAccountIsHiddenAndSigned", "Your account is hidden and signed out now. Signing in again before the 30 days end cancels deletion.")}</span>
                        </span>
                      </label>
                      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-destructive/30 bg-background p-3">
                        <input type="radio" name="delete-mode" value="immediate" checked={deleteMode === 'immediate'} onChange={() => setDeleteMode('immediate')} className="mt-1" />
                        <span>
                          <span className="block text-sm font-medium text-destructive">{t("settings.deleteImmediately", "Delete immediately")}</span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">{t("settings.permanentDeletionStartsNowAndCannot", "Permanent deletion starts now and cannot be cancelled.")}</span>
                        </span>
                      </label>
                    </fieldset>
                    <div>
                      <Label htmlFor="delete-confirm" className="text-xs">{t('settings.typeDeleteToConfirm')}</Label>
                      <Input
                        id="delete-confirm"
                        autoComplete="off"
                        value={deleteConfirmText}
                        onChange={e => setDeleteConfirmText(e.target.value)}
                        className="mt-1.5 rounded-lg"
                        placeholder="DELETE"
                      />
                    </div>
                    <Button
                      variant="destructive"
                      disabled={isDeletingAccount || deleteConfirmText !== 'DELETE'}
                      className="rounded-xl"
                      onClick={handleDeleteAccount}
                    >
                      {isDeletingAccount ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Trash2 className="w-4 h-4 me-2" />}
                      {deleteMode === 'grace' ? t("settings.scheduleDeletionIn30Days", "Schedule deletion in 30 days") : t('settings.permanentlyDeleteAccount')}
                    </Button>
                  </div>
                </div>
              )}

            </div>
          </div>
        </div>
      </div>
      {/* Work Experience Dialog */}
      <Dialog open={workDialog.open} onOpenChange={o => setWorkDialog(p => ({ ...p, open: o }))}>
        <DialogContent className="sm:max-w-lg rounded-xl">
          <DialogHeader><DialogTitle className="text-lg flex items-center gap-2"><Briefcase className="w-5 h-5 text-primary" />{workDialog.editing ? t('settings.editWorkExperience') : t('settings.addWorkExperience')}</DialogTitle></DialogHeader>
          <div className="py-2 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><div className="flex items-center justify-between gap-2"><Label htmlFor="work-title">{t('settings.jobTitle')} *</Label><CharCounter value={workForm.title} max={200} /></div><Input id="work-title" maxLength={200} value={workForm.title} onChange={e => setWorkForm(f => ({ ...f, title: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.seniorWriterPlaceholder')} /></div>
              <div><div className="flex items-center justify-between gap-2"><Label htmlFor="work-organization">{t('settings.organizationLabel')} *</Label><CharCounter value={workForm.organization} max={200} /></div><Input id="work-organization" maxLength={200} value={workForm.organization} onChange={e => setWorkForm(f => ({ ...f, organization: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.newYorkerPlaceholder')} /></div>
              <div><Label htmlFor="work-start-year">{t('settings.startYear')} *</Label><Input id="work-start-year" type="number" inputMode="numeric" value={workForm.startYear} onChange={e => setWorkForm(f => ({ ...f, startYear: Number(e.target.value) }))} className="mt-1.5 rounded-lg" min={1900} max={new Date().getFullYear()} /></div>
              <div><Label htmlFor="work-end-year">{t('settings.endYear')} <span className="text-muted-foreground text-xs">{t('settings.endYearHint')}</span></Label><Input id="work-end-year" type="number" inputMode="numeric" value={workForm.endYear} onChange={e => setWorkForm(f => ({ ...f, endYear: e.target.value }))} className="mt-1.5 rounded-lg" min={workForm.startYear || 1900} max={new Date().getFullYear()} placeholder={t('settings.endYearPlaceholder')} />{workForm.endYear && Number(workForm.endYear) < workForm.startYear && <p role="alert" className="mt-1 text-xs text-destructive">{t("settings.endYearCannotBeBeforeStart2", "End year cannot be before start year.")}</p>}</div>
            </div>
            <div><div className="flex items-center justify-between gap-2"><Label htmlFor="work-description">{t('settings.descriptionLabel')} <span className="text-muted-foreground text-xs">{t('settings.optional')}</span></Label><CharCounter value={workForm.description} max={1000} /></div><Textarea id="work-description" maxLength={1000} value={workForm.description} onChange={e => setWorkForm(f => ({ ...f, description: e.target.value }))} className="mt-1.5 rounded-lg resize-none" rows={3} placeholder={t('settings.describeRolePlaceholder')} /></div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setWorkDialog(p => ({ ...p, open: false }))} className="rounded-xl">{t('settings.cancel')}</Button>
            <Button onClick={handleSaveWork} disabled={isSavingWork} className="rounded-xl">
              {isSavingWork ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />} {t('settings.saveBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Education Dialog */}
      <Dialog open={eduDialog.open} onOpenChange={o => setEduDialog(p => ({ ...p, open: o }))}>
        <DialogContent className="sm:max-w-lg rounded-xl">
          <DialogHeader><DialogTitle className="text-lg flex items-center gap-2"><GraduationCap className="w-5 h-5 text-violet-600" />{eduDialog.editing ? t('settings.editEducation') : t('settings.addEducation')}</DialogTitle></DialogHeader>
          <div className="py-2 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><div className="flex items-center justify-between gap-2"><Label htmlFor="edu-school">{t('settings.schoolLabel')} *</Label><CharCounter value={eduForm.school} max={200} /></div><Input id="edu-school" maxLength={200} value={eduForm.school} onChange={e => setEduForm(f => ({ ...f, school: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.columbiaPlaceholder')} /></div>
              <div><div className="flex items-center justify-between gap-2"><Label htmlFor="edu-degree">{t('settings.degreeLabel')} *</Label><CharCounter value={eduForm.degree} max={200} /></div><Input id="edu-degree" maxLength={200} value={eduForm.degree} onChange={e => setEduForm(f => ({ ...f, degree: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.bachelorPlaceholder')} /></div>
              <div><div className="flex items-center justify-between gap-2"><Label htmlFor="edu-field">{t('settings.fieldOfStudy')} <span className="text-muted-foreground text-xs">{t('settings.optional')}</span></Label><CharCounter value={eduForm.field} max={200} /></div><Input id="edu-field" maxLength={200} value={eduForm.field} onChange={e => setEduForm(f => ({ ...f, field: e.target.value }))} className="mt-1.5 rounded-lg" placeholder={t('settings.creativeWritingPlaceholder')} /></div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label htmlFor="edu-start-year">{t('settings.startYear')} *</Label><Input id="edu-start-year" type="number" inputMode="numeric" value={eduForm.startYear} onChange={e => setEduForm(f => ({ ...f, startYear: Number(e.target.value) }))} className="mt-1.5 rounded-lg" min={1900} max={new Date().getFullYear()} /></div>
                <div><Label htmlFor="edu-end-year">{t('settings.endYear')}</Label><Input id="edu-end-year" type="number" inputMode="numeric" value={eduForm.endYear} onChange={e => setEduForm(f => ({ ...f, endYear: e.target.value }))} className="mt-1.5 rounded-lg" min={eduForm.startYear || 1900} max={new Date().getFullYear() + 10} placeholder={t('settings.endYearNowPlaceholder')} />{eduForm.endYear && Number(eduForm.endYear) < eduForm.startYear && <p role="alert" className="mt-1 text-xs text-destructive">{t("settings.endYearCannotBeBeforeStart2", "End year cannot be before start year.")}</p>}</div>
              </div>
            </div>
            <div><div className="flex items-center justify-between gap-2"><Label htmlFor="edu-description">{t('settings.descriptionLabel')} <span className="text-muted-foreground text-xs">{t('settings.optional')}</span></Label><CharCounter value={eduForm.description} max={1000} /></div><Textarea id="edu-description" maxLength={1000} value={eduForm.description} onChange={e => setEduForm(f => ({ ...f, description: e.target.value }))} className="mt-1.5 rounded-lg resize-none" rows={3} placeholder={t('settings.honorsPlaceholder')} /></div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEduDialog(p => ({ ...p, open: false }))} className="rounded-xl">{t('settings.cancel')}</Button>
            <Button onClick={handleSaveEdu} disabled={isSavingEdu} className="rounded-xl">
              {isSavingEdu ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />} {t('settings.saveBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppLayout>
  );
}

function MutedSection() {
  const t = useT();
  const { toast } = useToast();
  const [muted, setMuted] = useState<Array<{ id: number; username: string; displayName: string; avatarUrl: string | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unmutingId, setUnmutingId] = useState<number | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        const res = await apiFetch('/api/blocks/muted');
        if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load muted users.'));
        const data = await res.json();
        const list = Array.isArray(data?.muted) ? data.muted : Array.isArray(data) ? data : [];
        if (!cancelled) setMuted(list);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Could not load muted users.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [retryCount]);

  const unmute = async (id: number) => {
    setUnmutingId(id);
    try {
      const res = await apiFetch(`/api/blocks/mute/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not unmute this user.'));
      setMuted((prev) => prev.filter((u) => u.id !== id));
      toast({ title: t("settings.userUnmuted", "User unmuted") });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not unmute this user.', variant: 'destructive' });
    } finally {
      setUnmutingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t("settings.mutedUsers", "Muted users")}</h2>
        <p className="text-sm text-muted-foreground">{t("settings.peopleYouMutedTheirPostsAre", "People you muted. Their posts are hidden from you, but they can still see and interact with yours. Unmute to see them again.")}</p>
      </div>
      <Separator />
      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" />  {t("settings.loadingMutedUsers", "Loading muted users…")}</div>
      ) : loadError ? (
        <div className="py-6">
          <p role="alert" className="text-sm text-destructive">{loadError}</p>
          <Button variant="outline" className="mt-3 rounded-xl" onClick={() => setRetryCount((c) => c + 1)}>{t("common.tryAgain", "Try again")}</Button>
        </div>
      ) : muted.length === 0 ? (
        <div className="py-12 text-center text-muted-foreground">
          <VolumeX className="w-12 h-12 mx-auto mb-3 opacity-30" aria-hidden />
          <p>{t("settings.youHavenTMutedAnyone", "You haven’t muted anyone.")}</p>
        </div>
      ) : (
        <div className="divide-y divide-border/40 rounded-xl border border-border/50 px-4">
          {muted.map((u) => (
            <div key={u.id} className="flex min-h-16 items-center justify-between gap-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar className="h-10 w-10">
                  <AvatarImage src={mediaUrl(u.avatarUrl)} />
                  <AvatarFallback>{(u.displayName || u.username || '?').substring(0, 2).toUpperCase()}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{u.displayName}</p>
                  <p className="truncate text-xs text-muted-foreground">@{u.username}</p>
                </div>
              </div>
              <Button variant="outline" size="sm" className="min-h-10 rounded-lg" disabled={unmutingId === u.id} onClick={() => void unmute(u.id)}>
                {unmutingId === u.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t("motion.unmute", "Unmute")}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function BlockedSection() {
  const { toast } = useToast();
  const t = useT();
  const [blocked, setBlocked] = useState<Array<{ id: number; username: string; displayName: string; avatarUrl: string | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unblockingId, setUnblockingId] = useState<number | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    (async () => {
      try {
        const res = await apiFetch('/api/blocks');
        if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load blocked users.'));
        const data = await res.json();
        if (!cancelled) setBlocked(Array.isArray(data) ? data : []);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : 'Could not load blocked users.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [retryCount]);

  const unblock = async (id: number) => {
    setUnblockingId(id);
    try {
      const res = await apiFetch(`/api/blocks/${id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not unblock this user.'));
      setBlocked((prev) => prev.filter((u) => u.id !== id));
      toast({ title: t("settings.userUnblocked", "User unblocked") });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not unblock this user.', variant: 'destructive' });
    } finally {
      setUnblockingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t('settings.blockedUsers')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.blockedUsersDesc')}</p>
      </div>
      <Separator />
      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" />  {t("settings.loadingBlockedUsers", "Loading blocked users…")}</div>
      ) : loadError ? (
        <div className="py-6">
          <p role="alert" className="text-sm text-destructive">{loadError}</p>
          <Button variant="outline" className="mt-3 rounded-xl" onClick={() => setRetryCount((c) => c + 1)}>{t("common.tryAgain", "Try again")}</Button>
        </div>
      ) : blocked.length === 0 ? (
        <div className="py-12 text-center text-muted-foreground">
          <Shield className="w-12 h-12 mx-auto mb-3 opacity-30" />
          <p>{t('settings.youHaventBlockedAnyone')}</p>
        </div>
      ) : (
        <div className="divide-y divide-border/40 rounded-xl border border-border/50 px-4">
          {blocked.map((u) => (
            <div key={u.id} className="flex min-h-16 items-center justify-between gap-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <Avatar className="h-10 w-10">
                  <AvatarImage src={mediaUrl(u.avatarUrl)} />
                  <AvatarFallback>{(u.displayName || u.username || '?').substring(0, 2).toUpperCase()}</AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{u.displayName}</p>
                  <p className="truncate text-xs text-muted-foreground">@{u.username}</p>
                </div>
              </div>
              <Button variant="outline" size="sm" className="rounded-lg" disabled={unblockingId === u.id} onClick={() => void unblock(u.id)}>
                {unblockingId === u.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : t("profile.unblock", "Unblock")}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface StrikeRecord {
  id: number;
  reason: string;
  severity: number;
  createdAt: string;
  acknowledgedAt: string | null;
}

function WarningsSection() {
  const { token } = useAuthStore();
  const { toast } = useToast();
  const t = useT();
  const [strikes, setStrikes] = useState<StrikeRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setLoadError(true);
      return;
    }
    setLoading(true);
    setLoadError(false);
    (async () => {
      try {
        const res = await apiFetch('/api/strikes/me', { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error();
        const json = await res.json() as { strikes: StrikeRecord[] };
        setStrikes(Array.isArray(json?.strikes) ? json.strikes : []);
      } catch {
        setLoadError(true);
        toast({ title: t("settings.couldNotLoadWarnings", "Could not load warnings"), variant: 'destructive' });
      } finally {
        setLoading(false);
      }
    })();
  }, [token, toast, retryCount]);

  const acknowledge = async (id: number) => {
    if (!token) return;
    try {
      const res = await apiFetch(`/api/strikes/${id}/acknowledge`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.failedToAcknowledge')));
      setStrikes(prev => prev.map(s => s.id === id ? { ...s, acknowledgedAt: new Date().toISOString() } : s));
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('settings.failedToAcknowledge'), variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-4" data-testid="section-warnings">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t('strikes.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('strikes.issuedBy')}</p>
      </div>
      <Separator />
      {loading ? (
        <div className="py-8 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div>
      ) : loadError ? (
        <div className="py-6 text-center">
          <p role="alert" className="text-sm text-destructive">{t("settings.warningsCouldNotBeLoadedTry", "Warnings could not be loaded. Try again.")}</p>
          <Button variant="outline" className="mt-3" onClick={() => setRetryCount(count => count + 1)}>{t("common.tryAgain", "Try again")}</Button>
        </div>
      ) : strikes.length === 0 ? (
        <div className="py-12 text-center text-muted-foreground">
          <Shield className="w-12 h-12 mx-auto mb-3 opacity-30" />
          <p>{t('strikes.noWarnings')}</p>
        </div>
      ) : (
        <div className="space-y-3">
          {strikes.map(s => {
            const sevLabel = s.severity >= 3
              ? t('strikes.finalWarning')
              : s.severity === 2
                ? t('strikes.strike')
                : t('strikes.warning');
            return (
              <div key={s.id} className="border border-border rounded-xl p-4 flex items-start gap-3" data-testid={`strike-row-${s.id}`}>
                <AlertTriangle className={`w-5 h-5 shrink-0 mt-0.5 ${s.acknowledgedAt ? 'text-muted-foreground' : 'text-amber-500'}`} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium">{sevLabel}</span>
                    <span className="text-xs text-muted-foreground"><Timestamp value={s.createdAt} mode="datetime" /></span>
                    {s.acknowledgedAt && <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600">{t('strikes.acknowledged')}</span>}
                  </div>
                  <p className="text-sm mt-1 break-words">{s.reason}</p>
                </div>
                {!s.acknowledgedAt && (
                  <Button size="sm" variant="outline" onClick={() => acknowledge(s.id)} data-testid={`button-ack-${s.id}`}>
                    {t('strikes.acknowledge')}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface RewardsSummary {
  enabled: boolean;
  rewardsEnabled: boolean;
  coinsEnabled: boolean;
  referral: { code: string; shareUrl: string } | null;
  referrals: Array<{ id: number; username: string; displayName: string; joinedAt: string; status: string; rewardBonus: number }>;
  referralsShown: number;
  counts: { total: number; credited: number; creditedToday: number; capped: number; rewardsDisabled: number; flagged: number };
  caps: { rewardedPerDay: number; rewardedLifetime: number };
  nextMilestone: number | null;
  totalCoins: number;
  trustCoins: number;
  referralCoins: number;
  activityCoins: number;
}

const REFERRAL_STATUS_LABELS: Record<string, string> = {
  credited: 'Reward credited',
  rewards_disabled: 'Counted · rewards were off',
  daily_cap: 'Counted · daily reward cap reached',
  lifetime_cap: 'Counted · reward cap reached',
  attributed: 'Counted',
};

function InvitesSection() {
  const { toast } = useToast();
  const t = useT();
  const token = getStoredToken();
  const referralProgramEnabled = useFeature('referral_program_enabled');
  const coinsEnabled = useFeature('quillhive_coins_enabled');
  const [summary, setSummary] = useState<RewardsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const rewardsRes = await apiFetch('/api/rewards/mine', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!rewardsRes.ok) throw new Error(await getApiErrorMessage(rewardsRes, 'Could not load your referral link and rewards. Please try again.'));
      const rewards = await rewardsRes.json() as RewardsSummary;
      setSummary(rewards);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load your referral link and rewards. Please try again.');
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line */ }, []);

  const copyText = async (value: string, successTitle: string) => {
    try { await copyTextToClipboard(value); toast({ title: successTitle }); }
    catch { toast({ title: t('settings.copyFailed'), description: t("settings.copyItFromTheFieldInstead", "Copy it from the field instead."), variant: 'destructive' }); }
  };

  const shareLink = async (url: string) => {
    if (typeof navigator !== 'undefined' && 'share' in navigator) {
      try {
        await navigator.share({ title: t("settings.joinMeOnQuillHive", "Join me on QuillHive"), text: t("settings.joinMeOnQuillHiveYourQuill", "Join me on QuillHive, your quill is your voice, your hive is where it grows."), url });
        return;
      } catch { /* dismissed or unavailable: fall back to copying */ }
    }
    await copyText(url, t('settings.inviteLinkCopied'));
  };

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t('settings.inviteFriends')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.inviteFriendsDesc')}</p>
      </div>
      <Separator />

      {loading && <div className="py-6 text-center text-muted-foreground"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>}
      {loadError && !loading && <div className="py-3 text-center"><p role="alert" className="text-sm text-destructive">{loadError}</p><Button variant="outline" className="mt-3 min-h-11 rounded-xl" onClick={() => void load()}>{t("common.tryAgain", "Try again")}</Button></div>}

      {!loading && !loadError && referralProgramEnabled && summary?.referral && (
        <section className="rounded-xl border border-border/70 bg-background p-4">
          <h3 className="font-semibold">{t("settings.yourPersonalReferralLink", "Your personal referral link")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            
            {t("settings.youHaveOneReusableReferralCode", "You have one reusable referral code, unique to you. Share your link and anyone who signs up through it is attributed to you automatically.")}
            {summary.rewardsEnabled
              ? t("settings.rewardsAreOnUpToRewarded", "Rewards are on: up to {{v1}} rewarded referrals a day and {{v2}} in total. Referrals past a cap still count, they just earn no further bonus.", { v1: summary.caps.rewardedPerDay, v2: summary.caps.rewardedLifetime })
              : t("settings.rewardsAreCurrentlySwitchedOffBut", "Rewards are currently switched off, but referrals through your link still count.")}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <code className="min-w-0 flex-1 break-all rounded-lg bg-muted px-3 py-2 text-sm">{summary.referral.code}</code>
            <Button variant="outline" className="min-h-11 rounded-xl" onClick={() => void copyText(summary.referral!.code, 'Referral code copied')}><Copy className="me-2 h-4 w-4" />{t("settings.copyCode", "Copy code")}</Button>
            <Button variant="outline" className="min-h-11 rounded-xl" onClick={() => void copyText(summary.referral!.shareUrl, t('settings.inviteLinkCopied'))}><Copy className="me-2 h-4 w-4" />{t("post.copyLink", "Copy link")}</Button>
            <Button className="min-h-11 rounded-xl" onClick={() => void shareLink(summary.referral!.shareUrl)}><Share2 className="me-2 h-4 w-4" />{t("post.share", "Share")}</Button>
          </div>
          <p className="mt-2 break-all text-xs text-muted-foreground">{summary.referral.shareUrl}</p>
        </section>
      )}
      {!loading && !loadError && !referralProgramEnabled && (
        <p className="rounded-xl border border-muted p-4 text-sm text-muted-foreground">
          
          {t("settings.theReferralProgramIsCurrentlyUnavailable", "The referral program is currently unavailable, so new signups cannot be attributed to you right now.")}
          {summary && summary.counts.total > 0 ? t("settings.yourPastReferralsBelowAreUnchanged", "Your past referrals below are unchanged.") : ''}
        </p>
      )}

      {!loading && summary && (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-border/60 bg-card px-3 py-3 text-center">
            <dt className="text-xs text-muted-foreground">{t("settings.joinedViaYou", "Joined via you")}</dt>
            <dd className="text-xl font-semibold tabular-nums">{summary.counts.total}</dd>
          </div>
          <div className="rounded-xl border border-border/60 bg-card px-3 py-3 text-center">
            <dt className="text-xs text-muted-foreground">{t("settings.rewarded", "Rewarded")}</dt>
            <dd className="text-xl font-semibold tabular-nums">{summary.counts.credited}</dd>
          </div>
          <div className="rounded-xl border border-border/60 bg-card px-3 py-3 text-center">
            <dt className="text-xs text-muted-foreground">{t("settings.rewardedToday", "Rewarded today")}</dt>
            <dd className="text-xl font-semibold tabular-nums">{summary.counts.creditedToday} / {summary.caps.rewardedPerDay}</dd>
          </div>
          <div className="rounded-xl border border-border/60 bg-card px-3 py-3 text-center">
            <dt className="text-xs text-muted-foreground">{t("settings.nextMilestone", "Next milestone")}</dt>
            <dd className="text-xl font-semibold tabular-nums">{summary.nextMilestone ?? 'Reached'}</dd>
          </div>
        </dl>
      )}
      {!loading && summary && summary.counts.flagged > 0 && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
          {summary.counts.flagged} signup{summary.counts.flagged === 1 ? '' : 's'}  {t("settings.throughYourLinkCouldNotBe", "through your link could not be counted, for example, an account created from your own network, or using your own link. Those are flagged for admin review and earn no reward.")}
        </p>
      )}

      {coinsEnabled && !loading && summary && (
        <section className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-4">
          <div className="flex items-center gap-3"><Coins className="h-6 w-6 text-amber-500" /><div><p className="text-sm text-muted-foreground">{t("settings.yourQuillHiveCoinBalance", "Your QuillHive Coin balance")}</p><p className="text-2xl font-semibold tabular-nums">{summary?.totalCoins ?? 0} QHC</p></div></div>
          <p className="mt-2 text-xs text-muted-foreground">{t("settings.calculatedFromTrustScore", "Calculated from trust score (")}{summary.trustCoins}{t("settings.referrals", "), referrals (")}{summary.referralCoins}{t("settings.andOriginalPostsComments", "), and original posts/comments (")}{summary.activityCoins}{t("settings.quillHiveCoinsArePlatformPointsNot", "). QuillHive Coins are platform points, not cash.")}</p>
        </section>
      )}
      {!loading && summary && (
        <section className="space-y-3">
          <div>
            <h3 className="font-semibold">{t("settings.peopleYouInvited", "People you invited")}</h3>
            <p className="text-sm text-muted-foreground">
              {summary.counts.total} account{summary.counts.total === 1 ? '' : 's'}  {t("settings.joinedUsingYourReferralCode", "joined using your referral code")}
              {summary.referralsShown < summary.counts.total ? t("settings.showingTheMostRecent", ", showing the most recent {{v1}}", { v1: summary.referralsShown }) : ''}.
            </p>
          </div>
          {!summary.referrals.length ? <p className="rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground">{t("settings.noReferredAccountsYetShareYour", "No referred accounts yet. Share your link to invite creators.")}</p> : (
            <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70">
              {summary.referrals.map(referral => <div key={referral.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0"><p className="font-medium">{referral.displayName || referral.username}</p><p className="text-xs text-muted-foreground">@{referral.username}  {t("settings.joined", "· Joined")} <Timestamp value={referral.joinedAt} mode="date" /></p></div>
                <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-xs font-medium">{REFERRAL_STATUS_LABELS[referral.status] ?? 'Counted'}</span>
              </div>)}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

interface ApiKeyRow {
  id: number;
  name: string;
  keyPrefix: string;
  scopes: string[] | string | null;
  rateLimitPerMinute: number;
  isActive: boolean;
  lastUsedAt: string | null;
  createdAt: string;
}

interface BoostHistoryRow {
  id: number;
  status: string;
  plan: string;
  postId: number | null;
  postTitle: string | null;
  boostStartsAt?: string | null;
  boostEndsAt: string | null;
  createdAt: string;
  adminNote: string | null;
  paidAmountCents: number | null;
  refundCreditCents: number | null;
  refundStatus: string | null;
  currency?: string;
  provider?: string | null;
}

interface CreatorBalanceRow {
  currency: string;
  pendingCents: number;
  availableCents: number;
  withdrawableCents: number;
  reservedCents: number;
}

interface WithdrawRequestRow {
  id: number;
  amount: number;
  currency: string;
  method: string;
  status: string;
  adminNote?: string | null;
  createdAt: string;
  paidAt?: string | null;
}

const PLAN_LABELS: Record<string, { label: string; labelKey?: string; amount: string }> = {
  starter:   { label: 'Starter Boost', labelKey: 'settings.plan.starter',  amount: 'US$5.00' },
  growth:    { label: 'Growth Boost', labelKey: 'settings.plan.growth',   amount: 'US$15.00' },
  spotlight: { label: 'Spotlight', labelKey: 'settings.plan.spotlight',      amount: 'US$30.00' },
};

function formatMoney(cents: number, currency: string) {
  return `${currency} ${(cents / 100).toFixed(2)}`;
}

function BoostStatusBadge({ status }: { status: string }) {
  const t = useT();
  if (status === 'approved')
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-900/30 px-2 py-0.5 rounded-full"><CheckCircle2 className="w-3 h-3" />  {t("settings.activeStatus", "Active")}</span>;
  if (status === 'pending' || status === 'pending_payment')
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400 bg-amber-100 dark:bg-amber-900/30 px-2 py-0.5 rounded-full"><Clock className="w-3 h-3" />  {t("groups.pending", "Pending")}</span>;
  if (status === 'rejected')
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-900/30 px-2 py-0.5 rounded-full"><XCircle className="w-3 h-3" />  {t("ui.declined", "Declined")}</span>;
  if (status === 'expired' || status === 'completed')
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded-full"><CheckCircle2 className="w-3 h-3" />  {t("settings.finished", "Finished")}</span>;
  return <span className="text-xs text-muted-foreground capitalize">{status}</span>;
}

function BillingSection() {
  const t = useT();
  const creatorIncomeEnabled = useFeature('creator_income_enabled');
  const { toast } = useToast();
  const token = getStoredToken();
  const [boosts, setBoosts] = useState<BoostHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [balances, setBalances] = useState<CreatorBalanceRow[]>([]);
  const [withdrawRequests, setWithdrawRequests] = useState<WithdrawRequestRow[]>([]);
  const [earningsEnabled, setEarningsEnabled] = useState(false);
  const [payoutLoading, setPayoutLoading] = useState(true);
  const [payoutError, setPayoutError] = useState<string | null>(null);
  const [withdrawForm, setWithdrawForm] = useState({ amount: '', currency: '', method: 'bank_transfer', payoutDetails: '' });
  const [withdrawing, setWithdrawing] = useState(false);

  const loadPayouts = async () => {
    setPayoutLoading(true);
    setPayoutError(null);
    try {
      const res = await apiFetch('/api/payments/earnings/balance', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load your payout balance.'));
      const data = await res.json();
      const nextBalances: CreatorBalanceRow[] = Array.isArray(data.balances) ? data.balances : [];
      setBalances(nextBalances);
      setWithdrawRequests(Array.isArray(data.withdrawRequests) ? data.withdrawRequests : []);
      setEarningsEnabled(Boolean(data.earningsEnabled));
      setWithdrawForm((form) => ({
        ...form,
        currency: form.currency || nextBalances.find((b) => b.withdrawableCents > 0)?.currency || nextBalances[0]?.currency || '',
      }));
    } catch (error) {
      setPayoutError(error instanceof Error ? error.message : 'Could not load your payout balance.');
    } finally {
      setPayoutLoading(false);
    }
  };

  useEffect(() => { void loadPayouts(); /* eslint-disable-next-line */ }, [token, retryCount]);

  const submitWithdrawal = async () => {
    const amount = Number(withdrawForm.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({ title: t("settings.enterAnAmountGreaterThanZero", "Enter an amount greater than zero."), variant: 'destructive' });
      return;
    }
    setWithdrawing(true);
    try {
      const res = await apiFetch('/api/payments/earnings/withdraw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ amount, currency: withdrawForm.currency, method: withdrawForm.method, payoutDetails: withdrawForm.payoutDetails.trim() }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not request this withdrawal.'));
      toast({ title: t("workspace.services.withdrawRequested", "Withdrawal requested"), description: t("settings.theAmountIsReservedWhileAn", "The amount is reserved while an admin processes the payout manually.") });
      setWithdrawForm((form) => ({ ...form, amount: '', payoutDetails: '' }));
      await loadPayouts();
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not request this withdrawal.', variant: 'destructive' });
    } finally {
      setWithdrawing(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    apiFetch('/api/boost/my', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(async r => {
        if (!r.ok) throw new Error(await getApiErrorMessage(r, 'Could not load your boost history. Please try again.'));
        return r.json();
      })
      .then(d => setBoosts(Array.isArray(d) ? d : []))
      .catch(error => {
        setLoadError(error instanceof Error ? error.message : 'Could not load boost history.');
      })
      .finally(() => setLoading(false));
  }, [token, retryCount]);

  // Real boost statuses are approved/expired/rejected/pending_payment;
  // the old active/completed checks always counted zero.
  const activeCount = boosts.filter(b => b.status === 'approved' && !!b.boostEndsAt && new Date(b.boostEndsAt) > new Date() && (!b.boostStartsAt || new Date(b.boostStartsAt) <= new Date())).length;
  const totalSpentCents = boosts
    .reduce((sum, b) => sum + Math.max(0, (b.paidAmountCents ?? 0) - (b.refundCreditCents ?? 0)), 0);
  const totalSpent = totalSpentCents / 100;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t("settings.billingAmpBoosts", "Billing &amp; Boosts")}</h2>
        <p className="text-sm text-muted-foreground">{t("settings.yourBoostPaymentHistoryInUS", "Your boost payment history in US dollars (USD). Each row names the provider recorded for that payment, where one is known.")}</p>
      </div>
      <Separator />

      {!loading && !loadError && <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="rounded-xl border border-border/60 bg-card p-4">
          <p className="text-xs text-muted-foreground mb-1">{t("settings.totalBoosts", "Total Boosts")}</p>
          <p className="text-2xl font-bold">{boosts.length}</p>
        </div>
        <div className="rounded-xl border border-border/60 bg-card p-4">
          <p className="text-xs text-muted-foreground mb-1">{t("settings.activeNow", "Active Now")}</p>
          <p className="text-2xl font-bold text-emerald-500">{activeCount}</p>
        </div>
        <div className="rounded-xl border border-border/60 bg-card p-4">
          <p className="text-xs text-muted-foreground mb-1">{t("settings.totalSpentUSD", "Total Spent (USD)")}</p>
          <p className="text-2xl font-bold">{t("settings.uS", "US$")}{totalSpent.toFixed(2)}</p>
        </div>
      </div>}

      {payoutLoading && creatorIncomeEnabled ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" />  {t("settings.checkingPayoutBalance", "Checking payout balance…")}</div>
      ) : payoutError ? (
        <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
          <p role="alert" className="text-sm text-destructive">{payoutError}</p>
          <Button variant="outline" className="mt-3" onClick={() => void loadPayouts()}>{t("common.tryAgain", "Try again")}</Button>
        </div>
      ) : (balances.some((b) => b.pendingCents !== 0 || b.availableCents !== 0 || b.withdrawableCents !== 0 || b.reservedCents !== 0) || withdrawRequests.length > 0) && (
        <section className="rounded-xl border border-border/60 bg-card p-4 space-y-4" aria-labelledby="payouts-heading">
          <div>
            <h3 id="payouts-heading" className="font-semibold">{t("settings.creatorPayouts", "Creator payouts")}</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              
              {earningsEnabled
                ? t("settings.releasedEarningsSitInYourQuillHive", "Released earnings sit in your QuillHive balance. There is no automated payout provider: a withdrawal request reserves the amount, an admin pays you out-of-band using the details you provide, then marks the request paid. Earnings are not paid until that final step.")
                : t("settings.creatorEarningsOffSettlementOnly", "Creator earnings are switched off and QuillHive does not hold new Workspace earnings. This section only shows records from before the switch-off, so any amount already owed can still be settled. New withdrawal requests are paused, and there is no automated payout provider.")}
            </p>
          </div>
          {balances.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {balances.map((balance) => (
                <div key={balance.currency} className="rounded-xl border border-border/50 p-4">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{balance.currency} balance</p>
                  <dl className="mt-3 space-y-1.5 text-sm">
                    <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("workspace.services.withdrawable", "Withdrawable")}</dt><dd className="font-semibold tabular-nums">{formatMoney(balance.withdrawableCents, balance.currency)}</dd></div>
                    <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("settings.reservedInRequests", "Reserved in requests")}</dt><dd className="tabular-nums">{formatMoney(balance.reservedCents, balance.currency)}</dd></div>
                    <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{t("settings.pendingRelease", "Pending release")}</dt><dd className="tabular-nums">{formatMoney(balance.pendingCents, balance.currency)}</dd></div>
                  </dl>
                </div>
              ))}
            </div>
          )}
          {earningsEnabled && balances.some((b) => b.withdrawableCents > 0) && (
            <div className="space-y-3 border-t border-border/40 pt-4">
              <h4 className="font-medium">{t("settings.requestAWithdrawal", "Request a withdrawal")}</h4>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <Label htmlFor="withdraw-amount">{t("income.amount", "Amount")}</Label>
                  <Input id="withdraw-amount" type="number" inputMode="decimal" min="0.01" step="0.01" value={withdrawForm.amount} onChange={(e) => setWithdrawForm((f) => ({ ...f, amount: e.target.value }))} className="mt-1.5 rounded-lg" />
                </div>
                <div>
                  <Label htmlFor="withdraw-currency">{t("income.currency", "Currency")}</Label>
                  <Select value={withdrawForm.currency} onValueChange={(value) => setWithdrawForm((f) => ({ ...f, currency: value }))}>
                    <SelectTrigger id="withdraw-currency" className="mt-1.5 rounded-lg"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {balances.filter((b) => b.withdrawableCents > 0).map((b) => (
                        <SelectItem key={b.currency} value={b.currency}>{b.currency}, {formatMoney(b.withdrawableCents, b.currency)} withdrawable</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="withdraw-method">{t("settings.method", "Method")}</Label>
                  <Select value={withdrawForm.method} onValueChange={(value) => setWithdrawForm((f) => ({ ...f, method: value }))}>
                    <SelectTrigger id="withdraw-method" className="mt-1.5 rounded-lg"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="bank_transfer">{t("workspace.services.bankTransfer", "Bank transfer")}</SelectItem>
                      <SelectItem value="mobile_money">{t("workspace.services.mobileMoney", "Mobile money")}</SelectItem>
                      <SelectItem value="paypal">{t("workspace.payPal", "PayPal")}</SelectItem>
                      <SelectItem value="other">{t("profile.otherIdentity", "Other")}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="withdraw-details">{t("workspace.services.payoutDetails", "Payout details")}</Label>
                  <CharCounter value={withdrawForm.payoutDetails} max={500} />
                </div>
                <Textarea id="withdraw-details" maxLength={500} value={withdrawForm.payoutDetails} onChange={(e) => setWithdrawForm((f) => ({ ...f, payoutDetails: e.target.value }))} className="mt-1.5 rounded-lg" rows={3} placeholder={t("settings.accountNameBankAndAccountNumber", "Account name, bank and account number, or the mobile-money/PayPal details an admin should pay.")} />
                <p className="mt-1 text-xs text-muted-foreground">{t("settings.onlyUsedToProcessThisPayout", "Only used to process this payout manually. Double-check the details before submitting.")}</p>
              </div>
              <Button className="rounded-xl" disabled={withdrawing || !withdrawForm.amount || !withdrawForm.currency || withdrawForm.payoutDetails.trim().length < 3} onClick={() => void submitWithdrawal()}>
                {withdrawing ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Coins className="w-4 h-4 me-2" />}
                
                {t("workspace.services.requestWithdraw", "Request withdrawal")}
              </Button>
            </div>
          )}
          {withdrawRequests.length > 0 && (
            <div className="space-y-2 border-t border-border/40 pt-4">
              <h4 className="font-medium">{t("settings.withdrawalRequests", "Withdrawal requests")}</h4>
              {withdrawRequests.map((request) => (
                <div key={request.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/50 px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium tabular-nums">{request.currency} {Number(request.amount).toFixed(2)} · <span className="capitalize">{request.method.split('_').join(' ')}</span></p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      
                      {t("settings.requested", "Requested")} <Timestamp value={request.createdAt} mode="date" />
                      {request.paidAt && <>  {t("settings.paid", "· paid")} <Timestamp value={request.paidAt} mode="date" /></>}
                      {request.adminNote && <> · {request.adminNote}</>}
                    </p>
                  </div>
                  <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-medium capitalize">{request.status}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <div>
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">{t("settings.paymentHistory", "Payment History")}</h3>
        {loading ? (
          <div className="space-y-2">
            {[1, 2, 3].map(i => <div key={i} className="h-16 rounded-xl bg-muted animate-pulse" />)}
          </div>
        ) : loadError ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
            <p role="alert" className="text-sm text-destructive">{loadError}</p>
            <Button variant="outline" className="mt-3" onClick={() => setRetryCount(count => count + 1)}>{t("common.tryAgain", "Try again")}</Button>
          </div>
        ) : boosts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/60 py-12 text-center">
            <Rocket className="w-10 h-10 mx-auto mb-3 text-muted-foreground/30" />
            <p className="text-sm text-muted-foreground">{t("settings.noBoostsYet", "No boosts yet.")}</p>
            <p className="text-xs text-muted-foreground mt-1">{t("settings.boostAPostToAmplifyYour", "Boost a post to amplify your reach.")}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {boosts.map(b => {
              const planInfo = PLAN_LABELS[b.plan] ?? { label: b.plan, amount: '-' };
              return (
                <div key={b.id} className="flex items-center justify-between gap-3 border border-border/60 rounded-xl px-4 py-3 bg-card">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm">{planInfo.labelKey ? t(planInfo.labelKey, planInfo.label) : planInfo.label}</span>
                      <span className="text-xs font-semibold text-primary">{b.paidAmountCents != null ? `US$${(b.paidAmountCents / 100).toFixed(2)}` : planInfo.amount}</span>
                      {b.provider && <span className="text-xs text-muted-foreground">via {b.provider}</span>}
                      {b.refundStatus === 'credit_owed' && b.refundCreditCents ? (
                        <span className="text-xs font-medium text-amber-600">{t("settings.refundCreditUS", "Refund credit US$")}{(b.refundCreditCents / 100).toFixed(2)} owed</span>
                      ) : null}
                      <BoostStatusBadge status={b.status} />
                    </div>
                    {b.postTitle && (
                      <p className="text-xs text-muted-foreground mt-0.5 truncate">"{b.postTitle}"</p>
                    )}
                    <p className="text-xs text-muted-foreground mt-0.5">
                      <Timestamp value={b.createdAt} mode="date" />
                      {b.boostEndsAt && b.status === 'approved' && (
                        <>  {t("settings.ends", "· ends")} {new Date(b.boostEndsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</>
                      )}
                    </p>
                    {b.adminNote && b.status === 'rejected' && (
                      <p className="text-xs text-destructive mt-0.5">{b.adminNote}</p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-border/60 bg-muted/30 p-4 text-xs text-muted-foreground space-y-1">
        <p className="font-medium text-foreground text-sm">{t("settings.paymentsAndSupport", "Payments and support")}</p>
        <p>{t("settings.boostPricesAreInUSDollars", "Boost prices are in US dollars (USD). Card payments are handled by the provider named on each row above; QuillHive does not store your card details.")}</p>
        <p>{t("settings.forDisputesOrRefundsUseThe", "For disputes or refunds, use the in-app")} <a href="/support" className="underline hover:text-primary">{t("nav.support", "Support")}</a>  {t("settings.pageSoYourAccountAndPayment", "page so your account and payment history are attached to the request.")}</p>
      </div>
    </div>
  );
}

function ApiKeysSection() {
  const { toast } = useToast();
  const t = useT();
  const token = getStoredToken();
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch(apiUrl('/api/me/api-keys'), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load API keys. Please try again.'));
      const data = await res.json();
      const list: ApiKeyRow[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.apiKeys) ? data.apiKeys : Array.isArray(data) ? data : [];
      setKeys(list);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load API keys.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [token]);

  const create = async () => {
    if (!newKeyName.trim()) {
      toast({ title: t('settings.nameRequired'), variant: 'destructive' });
      return;
    }
    setCreating(true);
    try {
      const res = await apiFetch(apiUrl('/api/me/api-keys'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        credentials: 'include',
        body: JSON.stringify({ name: newKeyName.trim() }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.failedToCreateKey')));
      const data = await res.json();
      const raw = data?.data?.key || data?.key || data?.apiKey?.key || data?.rawKey;
      if (raw) setRevealedKey(raw);
      setNewKeyName('');
      await load();
      toast({ title: t('settings.apiKeyCreated') });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('settings.failedToCreateKey'), variant: 'destructive' });
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (id: number) => {
    if (!confirm(t('settings.revokeKeyConfirm'))) return;
    try {
      const res = await apiFetch(apiUrl(`/api/me/api-keys/${id}`), {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, t('settings.failedToRevokeKey')));
      await load();
      toast({ title: t('settings.apiKeyRevoked') });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : t('settings.failedToRevokeKey'), variant: 'destructive' });
    }
  };

  const copyKey = async () => {
    if (!revealedKey) return;
    try {
      await copyTextToClipboard(revealedKey);
      toast({ title: t("settings.aPIKeyCopied", "API key copied") });
    } catch {
      toast({ title: t('settings.couldNotCopy'), variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t('settings.apiKeys')}</h2>
        <p className="text-sm text-muted-foreground">
          {t('settings.apiKeysDesc')}
        </p>
        <p className="text-sm text-muted-foreground">
          
          {t("settings.aPIKeysAreCurrentlySuperAdmin2", "API keys are currently managed by the QuillHive team only, they are not per-user keys and regular members cannot create them. For your own integrations, use Webhooks under Creator tools instead.")}
        </p>
      </div>
      <Separator />

      {revealedKey && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-3" data-testid="reveal-api-key">
          <p className="text-sm font-medium text-amber-700 dark:text-amber-300">
            {t('settings.copyThisKeyNow')}
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 rounded-md bg-background px-3 py-2 text-xs font-mono break-all">{revealedKey}</code>
            <Button size="sm" variant="outline" onClick={copyKey}>{t('settings.copy')}</Button>
            <Button size="sm" variant="ghost" onClick={() => setRevealedKey(null)}>{t('settings.dismiss')}</Button>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-border/60 bg-card p-4 space-y-3">
        <Label htmlFor="new-key-name">{t('settings.newKey')}</Label>
        <div className="flex gap-2">
          <Input
            id="new-key-name"
            placeholder={t('settings.newKeyPlaceholder')}
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            data-testid="input-new-api-key-name"
          />
          <Button onClick={create} disabled={creating} data-testid="button-create-api-key">
            {creating ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Plus className="w-4 h-4 me-2" />}
            {t('settings.generate')}
          </Button>
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">{t('settings.loading')}</p>
      ) : loadError ? (
        <div>
          <p role="alert" className="text-sm text-destructive">{loadError}</p>
          <Button variant="outline" className="mt-3" onClick={() => void load()}>{t("common.tryAgain", "Try again")}</Button>
        </div>
      ) : keys.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('settings.noApiKeysYet')}</p>
      ) : (
        <div className="space-y-2">
          {keys.map((k) => (
            <div
              key={k.id}
              className="flex items-center justify-between gap-3 border border-border rounded-xl px-4 py-3"
              data-testid={`row-api-key-${k.id}`}
            >
              <div className="min-w-0">
                <p className="font-medium truncate">{k.name}</p>
                <p className="text-xs text-muted-foreground font-mono">
                  {k.keyPrefix}…
                  {k.lastUsedAt ? <> · {t('settings.lastUsedPrefix')} <Timestamp value={k.lastUsedAt} mode="date" /></> : ` · ${t('settings.neverUsed')}`}
                </p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => revoke(k.id)} data-testid={`button-revoke-key-${k.id}`}>
                <X className="w-4 h-4 me-1" /> {t('settings.revoke')}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
