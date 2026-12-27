import { useState, useEffect, useRef } from 'react';
import { Timestamp } from '@/lib/postTimestamp';
import { AppLayout } from '@/components/layout/AppLayout';
import { useAuthStore } from '@/store/auth';
import { useUpdateMyProfile } from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useTheme } from '@/hooks/use-theme';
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
import { apiFetch, apiUrl, getApiErrorMessage, getStoredToken, mediaUrl } from '@/lib/api';
import { uploadFile } from '@/lib/uploadFile';
import { useI18n, useT, SUPPORTED_LANGS } from '@/lib/i18n';
import { IDENTITY_VALUES, identityLabel } from '@/lib/identity';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { SessionsCard } from '@/components/settings/SessionsCard';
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
  CheckCircle2, Clock, XCircle,
} from 'lucide-react';

const SECTION_IDS: Section[] = ['profile', 'account', 'security', 'privacy', 'experience', 'education', 'notifications', 'appearance', 'connectedApps', 'language', 'invites', 'warnings', 'blocked', 'billing', 'apiKeys', 'sessions', 'creatorTools', 'danger'];
function sectionFromHash(): Section {
  if (typeof window === 'undefined') return 'account';
  const raw = window.location.hash.replace(/^#/, '');
  const aliases: Record<string, Section> = { invite: 'invites', 'invite-friends': 'invites', 'connected-apps': 'connectedApps', 'creator-tools': 'creatorTools', 'api-keys': 'apiKeys' };
  if (aliases[raw]) return aliases[raw];
  return (SECTION_IDS as string[]).includes(raw) ? (raw as Section) : 'account';
}
type Section = 'profile' | 'account' | 'security' | 'privacy' | 'experience' | 'education' | 'notifications' | 'appearance' | 'connectedApps' | 'language' | 'invites' | 'warnings' | 'blocked' | 'billing' | 'apiKeys' | 'sessions' | 'creatorTools' | 'danger';

interface WorkEntry { id: number; title: string; organization: string; startYear: number; endYear?: number | null; description?: string | null; }
interface EduEntry { id: number; school: string; degree: string; field?: string | null; startYear: number; endYear?: number | null; description?: string | null; }
type NotifPrefs = Record<string, { inApp: boolean; push: boolean; email: boolean }>;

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
  const { theme, toggleTheme } = useTheme();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const token = getStoredToken();
  const [activeSection, setActiveSectionState] = useState<Section>(() => sectionFromHash());
  const setActiveSection = (section: Section) => {
    setActiveSectionState(section);
    window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}#${section}`);
  };
  useEffect(() => {
    const onHashChange = () => setActiveSectionState(sectionFromHash());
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
  const [twofaStatus, setTwofaStatus] = useState<{ enabled: boolean } | null>(null);
  const [twofaStatusLoading, setTwofaStatusLoading] = useState(true);
  const [twofaStatusLoadError, setTwofaStatusLoadError] = useState<string | null>(null);
  const [twofaSecret, setTwofaSecret] = useState<string | null>(null);
  const [twofaCode, setTwofaCode] = useState('');
  const [twofaBusy, setTwofaBusy] = useState(false);

  // Account deletion state
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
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

  const fetch2faStatus = async () => {
    setTwofaStatusLoading(true);
    setTwofaStatusLoadError(null);
    try {
      const res = await apiFetch('/api/auth/2fa/status', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not load two-factor authentication status.'));
      const data = await res.json() as { enabled?: unknown };
      if (typeof data.enabled !== 'boolean') throw new Error('The two-factor status response was invalid.');
      setTwofaStatus({ enabled: data.enabled });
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
      toast({ title: 'Privacy saved', description: 'Your visibility settings are up to date.' });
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
    if (!('credentials' in navigator) || typeof window.PublicKeyCredential === 'undefined') {
      toast({ title: t('settings.passkeyNotSupported'), variant: 'destructive' });
      return;
    }
    setPasskeyAdding(true);
    try {
      const optsRes = await apiFetch('/api/auth/passkey/registration-options', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!optsRes.ok) throw new Error('Could not start passkey registration');
      const { challengeId, publicKeyOptions } = await optsRes.json();
      const b64uToBuf = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)).buffer;
      const opts: any = { ...publicKeyOptions, challenge: b64uToBuf(publicKeyOptions.challenge), user: { ...publicKeyOptions.user, id: new TextEncoder().encode(String(publicKeyOptions.user.id)) } };
      const cred = (await navigator.credentials.create({ publicKey: opts })) as any;
      if (!cred) throw new Error('Cancelled');
      const bufToB64u = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const credentialId = bufToB64u(cred.rawId);
      const attestationObject = bufToB64u(cred.response.attestationObject);
      const clientDataJSON = bufToB64u(cred.response.clientDataJSON);
      const transports = Array.isArray(cred.response.getTransports?.())
        ? cred.response.getTransports()
        : [];
      const deviceName = `${navigator.platform || 'Device'} · ${new Date().toLocaleDateString()}`;
      const reg = await apiFetch('/api/auth/passkey/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ challengeId, credentialId, attestationObject, clientDataJSON, transports, deviceName }),
      });
      if (!reg.ok) {
        const err = await reg.json().catch(() => ({}));
        throw new Error(err?.error || 'Passkey registration failed');
      }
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
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Delete failed');
      setPasskeys((ps) => ps.filter((p) => p.id !== id));
      toast({ title: 'Passkey removed' });
    } catch {
      toast({ title: t('settings.couldNotRemovePasskey'), variant: 'destructive' });
    }
  };

  const setup2fa = async () => {
    setTwofaBusy(true);
    try {
      const res = await apiFetch('/api/auth/2fa/setup', { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      setTwofaSecret(data.secret || data.otpauth || null);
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
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('settings.enterSixDigitCode'));
      toast({ title: t('settings.twoFaEnabled') });
      setTwofaSecret(null);
      setTwofaCode('');
      fetch2faStatus();
    } catch (e: any) {
      toast({ title: e?.message || t('settings.failedToEnableTwoFA'), variant: 'destructive' });
    } finally { setTwofaBusy(false); }
  };

  const disable2fa = async () => {
    if (!twofaCode || twofaCode.length !== 6) { toast({ title: t('settings.enterCodeToConfirm'), variant: 'destructive' }); return; }
    setTwofaBusy(true);
    try {
      const res = await apiFetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ token: twofaCode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      toast({ title: t('settings.twoFaDisabled') });
      setTwofaCode('');
      fetch2faStatus();
    } catch (e: any) {
      toast({ title: e?.message || t('settings.failedToDisableTwoFA'), variant: 'destructive' });
    } finally { setTwofaBusy(false); }
  };

  const handleExportData = async () => {
    setIsExporting(true);
    try {
      const res = await apiFetch('/api/auth/me/export', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error('Failed to export');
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
        body: JSON.stringify({ confirm: 'DELETE' }),
      });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not delete your account. Please try again.'));
      localStorage.removeItem('qh_token');
      localStorage.removeItem('qh_refresh_token');
      window.location.href = '/login';
    } catch (e: any) {
      toast({ title: e?.message || t('settings.failedToDeleteAccount'), variant: 'destructive' });
      setIsDeletingAccount(false);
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
      toast({ title: 'Verification email sent', description: 'Check your inbox for a fresh link.' });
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
      const data = await res.json() as { preferences?: unknown };
      if (!isNotifPrefs(data.preferences)) {
        throw new Error('The notification preferences response was invalid.');
      }
      setNotifPrefs(data.preferences);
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
      toast({ title: 'Notification preference saved' });
    } catch (error) {
      setNotifPrefs(prev => prev ? { ...prev, [type]: previous } : prev);
      toast({ title: error instanceof Error ? error.message : 'Could not save notification preferences.', variant: 'destructive' });
    } finally { setIsSavingNotifPref(false); }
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
    if (!workForm.title || !workForm.organization || !workForm.startYear) { toast({ title: t('settings.titleOrgYearRequired'), variant: 'destructive' }); return; }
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
    if (!eduForm.school || !eduForm.degree || !eduForm.startYear) { toast({ title: t('settings.schoolDegreeYearRequired'), variant: 'destructive' }); return; }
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

  const sections = [
    { id: 'profile' as Section, icon: User, label: t('settings.profile') },
    { id: 'account' as Section, icon: Lock, label: t('settings.account') },
    { id: 'security' as Section, icon: KeyRound, label: t('settings.security', 'Security') },
    { id: 'privacy' as Section, icon: Shield, label: t('settings.privacy') },
    { id: 'creatorTools' as Section, icon: Briefcase, label: t('settings.creatorTools', 'Creator tools') },
    { id: 'experience' as Section, icon: Briefcase, label: t('settings.workExperience') },
    { id: 'education' as Section, icon: GraduationCap, label: t('settings.educationSection') },
    { id: 'notifications' as Section, icon: Bell, label: t('settings.notifications') },
    { id: 'appearance' as Section, icon: Palette, label: t('settings.appearance') },
    { id: 'connectedApps' as Section, icon: Link2, label: t('settings.connectedApps', 'Connected Apps') },
    { id: 'language' as Section, icon: Globe, label: t('settings.language') },
    { id: 'invites' as Section, icon: User, label: t('settings.inviteFriends') },
    { id: 'warnings' as Section, icon: AlertTriangle, label: t('settings.warnings') },
    { id: 'blocked' as Section, icon: Eye, label: t('settings.blockedUsers') },
    { id: 'billing' as Section, icon: CreditCard, label: t('settings.billingBoosts', 'Billing & Boosts') },
    ...((user as { role?: string } | null)?.role === 'super_admin' ? [{ id: 'apiKeys' as Section, icon: KeyRound, label: t('settings.apiKeys') }] : []),
    { id: 'danger' as Section, icon: Trash2, label: t('settings.deleteAccount'), danger: true },
  ];
  const sectionGroups = [
    { id: 'account', icon: User, label: t('settings.account', 'Account'), description: t('settings.groupAccountDesc', 'Your account is the name people find and the language QuillHive speaks with you.'), defaultSection: 'account' as Section },
    { id: 'privacy', icon: Eye, label: t('settings.groupPrivacy', 'Privacy'), description: t('settings.groupPrivacyDesc', 'Choose what your hive can see and how people can reach you.'), defaultSection: 'privacy' as Section },
    { id: 'security', icon: Shield, label: t('settings.groupSecurity', 'Security'), description: t('settings.groupSecurityDesc', 'Keep the keys to your voice in your hands.'), defaultSection: 'security' as Section },
    { id: 'notifications', icon: Bell, label: t('settings.notifications', 'Notifications'), description: t('settings.groupNotificationsDesc', 'Choose which signals are worth a tap, and where they should land.'), defaultSection: 'notifications' as Section },
    { id: 'sessions', icon: Smartphone, label: t('settings.groupSessions', 'Sessions'), description: t('settings.groupSessionsDesc', 'See where your account is signed in and close doors you no longer use.'), defaultSection: 'sessions' as Section },
    { id: 'creator', icon: Briefcase, label: t('settings.groupCreator', 'Creator'), description: t('settings.groupCreatorDesc', 'Shape how your work is discovered and where it can grow.'), defaultSection: 'creatorTools' as Section },
    { id: 'danger', icon: Trash2, label: t('settings.groupDanger', 'Danger zone'), description: t('settings.groupDangerDesc', 'Take your data with you or close your QuillHive account.'), defaultSection: 'danger' as Section },
  ];
  const getGroupId = (section: Section) => {
    if (section === 'privacy' || section === 'security' || section === 'notifications' || section === 'sessions' || section === 'danger') return section;
    if (section === 'profile' || section === 'experience' || section === 'education' || section === 'creatorTools') return 'creator';
    return 'account';
  };
  const activeGroup = sectionGroups.find((group) => group.id === getGroupId(activeSection)) ?? sectionGroups[0];
  const groupedSections = sections.filter((section) => getGroupId(section.id) === activeGroup.id && section.id !== activeGroup.defaultSection);

  return (
    <AppLayout>
      <div className="max-w-5xl mx-auto px-4 md:px-0 py-4">
        <BackButton />
        <h1 className="text-3xl font-serif font-bold mb-2">{t('settings.title')}</h1>
        <p className="text-sm text-muted-foreground mb-6">Your quill is your voice. Your hive is where it grows.</p>

        <div className="grid grid-cols-2 gap-2 mb-5 md:hidden">
          {sectionGroups.map((group) => {
            const Icon = group.icon;
            const isActive = activeGroup.id === group.id;
            return (
              <button key={group.id} onClick={() => setActiveSection(group.defaultSection)} aria-current={isActive ? 'page' : undefined}
                className={`min-h-12 flex items-center gap-2 rounded-xl border px-3 py-2 text-start text-sm font-medium ${isActive ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border/60 bg-card text-muted-foreground'}`}>
                <Icon className="w-4 h-4 shrink-0" />{group.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col md:flex-row gap-6">
          <nav aria-label="Settings sections" className="hidden md:block md:w-60 shrink-0">
            <div className="space-y-1">
              {sectionGroups.map((group) => {
                const Icon = group.icon;
                const isActive = activeGroup.id === group.id;
                return (
                  <button key={group.id} onClick={() => setActiveSection(group.defaultSection)} aria-current={isActive ? 'page' : undefined}
                    className={`w-full min-h-12 flex items-center gap-3 rounded-xl px-4 py-3 text-start transition-colors ${isActive ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/50 hover:text-foreground'}`}>
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="font-medium text-sm">{group.label}</span>
                    <ChevronRight className={`w-3 h-3 ms-auto ${isActive ? 'opacity-100' : 'opacity-40'}`} />
                  </button>
                );
              })}
            </div>
          </nav>

          <div className="flex-1 min-w-0">
            <header className="mb-5">
              <h2 className="text-xl font-semibold mb-1">{activeGroup.label}</h2>
              <p className="text-sm text-muted-foreground">{activeGroup.description}</p>
              {groupedSections.length > 0 && (
                <nav aria-label={`${activeGroup.label} settings`} className="flex flex-wrap gap-2 mt-4">
                  {[{ id: activeGroup.defaultSection, label: activeGroup.label }, ...groupedSections.map(({ id, label }) => ({ id, label }))].map((section) => (
                    <button key={section.id} onClick={() => setActiveSection(section.id)} aria-current={activeSection === section.id ? 'page' : undefined}
                      className={`min-h-10 rounded-lg border px-3 py-2 text-sm ${activeSection === section.id ? 'border-primary/40 bg-primary/10 text-primary' : 'border-border/60 bg-card text-muted-foreground hover:text-foreground'}`}>
                      {section.label}
                    </button>
                  ))}
                </nav>
              )}
            </header>
            <div className="min-w-0">

              {/* PROFILE SECTION */}
              {activeSection === 'profile' && (
                <div className="space-y-6">
                  <div><h2 className="text-xl font-semibold mb-1">{t('settings.profileSectionTitle')}</h2><p className="text-sm text-muted-foreground">{t('settings.profileSectionDesc')}</p></div>
                  <Separator />

                  {/* Photo uploads */}
                  <div className="space-y-4">
                    <h3 className="font-medium text-sm text-muted-foreground uppercase tracking-wider">{t('settings.profilePhotos')}</h3>
                    <div>
                      <Label className="mb-2 block">{t('settings.coverPhoto')}</Label>
                      <div className="relative w-full h-32 rounded-xl overflow-hidden bg-muted border border-border group cursor-pointer" onClick={() => coverInputRef.current?.click()}>
                        {profileForm.coverUrl ? <img src={mediaUrl(profileForm.coverUrl)} alt="Cover" onError={event => { event.currentTarget.onerror = null; event.currentTarget.src = `${import.meta.env.BASE_URL}images/default-cover.png`; }} className="w-full h-full object-cover" /> : <div className="w-full h-full flex items-center justify-center text-muted-foreground"><Camera className="w-8 h-8" /></div>}
                        <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                          {isUploadingCover ? <Loader2 className="w-6 h-6 text-white animate-spin" /> : <Upload className="w-6 h-6 text-white" />}
                        </div>
                      </div>
                      <input ref={coverInputRef} type="file" accept="image/*" className="hidden" onChange={handleCoverUpload} />
                    </div>
                    <div className="flex items-center gap-5">
                      <div className="relative">
                        <Avatar className="w-20 h-20 border-2 border-border">
                          <AvatarImage src={mediaUrl(profileForm.avatarUrl)} />
                          <AvatarFallback className="text-xl font-serif bg-primary/10 text-primary">{profileForm.displayName.substring(0, 2).toUpperCase() || 'QH'}</AvatarFallback>
                        </Avatar>
                        <button onClick={() => avatarInputRef.current?.click()} className="absolute -bottom-1 -end-1 bg-primary text-primary-foreground rounded-full p-1.5 shadow-md hover:bg-primary/90">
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
                      <Label htmlFor="profile-date-of-birth">Birthday</Label>
                      <Input
                        id="profile-date-of-birth"
                        type="date"
                        value={profileForm.dateOfBirth}
                        max={new Date().toISOString().slice(0, 10)}
                        onChange={event => setProfileForm(form => ({ ...form, dateOfBirth: event.target.value }))}
                        className="mt-1.5 max-w-xs rounded-xl"
                      />
                      <p className="mt-1 text-xs text-muted-foreground">Optional. Used only to send you a private QuillHive birthday notification; it is never shown on your public profile.</p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div><Label>{t('settings.displayNameLabel')}</Label><Input value={profileForm.displayName} onChange={e => setProfileForm(f => ({ ...f, displayName: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.displayNamePlaceholder')} /></div>
                      <div>
                        <Label>{t('settings.headlineLabel')}</Label>
                        <Input value={profileForm.headline} onChange={e => setProfileForm(f => ({ ...f, headline: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.headlinePlaceholder')} />
                        <p className="text-xs text-muted-foreground mt-1">{t('settings.headlineHint')}</p>
                      </div>
                    </div>
                    <div><Label>{t('settings.bio')}</Label><Textarea value={profileForm.bio} onChange={e => setProfileForm(f => ({ ...f, bio: e.target.value }))} className="mt-1.5 rounded-xl resize-none" rows={3} placeholder={t('settings.bioPlaceholder')} /></div>
                    <div>
                      <Label>{t('settings.identityLabel', 'What best describes you')}</Label>
                      <Select value={profileForm.identityType || 'none'} onValueChange={value => setProfileForm(f => ({ ...f, identityType: value === 'none' ? null : value }))}>
                        <SelectTrigger className="mt-1.5 rounded-xl"><SelectValue placeholder={t('settings.identityPlaceholder', 'Choose what fits you best')} /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">{t('settings.identityNotSpecified', 'Not specified')}</SelectItem>
                          {IDENTITY_VALUES.map((identity) => <SelectItem key={identity} value={identity}>{identityLabel(identity, t)}</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <p className="mt-1 text-xs text-muted-foreground">{t('settings.identityHint', 'QuillHive is for everyone — creators, students, professionals, hobbyists and anyone with something to share. This appears on your profile.')}</p>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div><Label>{t('settings.locationLabel')}</Label><Input value={profileForm.location} onChange={e => setProfileForm(f => ({ ...f, location: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.locationPlaceholder')} /></div>
                      <div>
                        <Label>{t('settings.countryLabel')}</Label>
                        <Select value={profileForm.country || 'none'} onValueChange={v => setProfileForm(f => ({ ...f, country: v === 'none' ? '' : v }))}>
                          <SelectTrigger className="mt-1.5 rounded-xl"><SelectValue placeholder={t('settings.selectCountry')} /></SelectTrigger>
                          <SelectContent className="max-h-64">
                            <SelectItem value="none">{t('settings.countryNotSpecified')}</SelectItem>
                            {COUNTRIES.map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <div><Label>{t('settings.websiteLabel')}</Label><Input value={profileForm.website} onChange={e => setProfileForm(f => ({ ...f, website: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.websitePlaceholder')} /></div>
                  </div>

                  <Separator />

                  {/* Social links */}
                  <div className="space-y-3">
                    <h3 className="font-medium text-sm text-muted-foreground uppercase tracking-wider">{t('settings.socialLinks')}</h3>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {[
                        { icon: Facebook, key: 'facebook', placeholder: 'Facebook profile URL', color: 'text-blue-600', bg: 'bg-blue-50 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800' },
                        { icon: Linkedin, key: 'linkedin', placeholder: 'LinkedIn profile URL', color: 'text-blue-700', bg: 'bg-blue-50 dark:bg-blue-950/30 border-blue-200 dark:border-blue-800' },
                        { icon: Twitter, key: 'twitter', placeholder: 'Twitter/X profile URL', color: 'text-slate-700 dark:text-slate-300', bg: 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-700' },
                        { icon: Instagram, key: 'instagram', placeholder: 'Instagram profile URL', color: 'text-pink-600', bg: 'bg-pink-50 dark:bg-pink-950/30 border-pink-200 dark:border-pink-800' },
                      ].map(({ icon: Icon, key, placeholder, color, bg }) => (
                        <div key={key} className="flex items-center gap-2">
                          <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${bg}`}><Icon className={`w-4 h-4 ${color}`} /></div>
                          <Input value={(profileForm as any)[key]} onChange={e => setProfileForm(f => ({ ...f, [key]: e.target.value }))} className="rounded-xl" placeholder={placeholder} />
                        </div>
                      ))}
                    </div>
                  </div>

                  <Separator />

                  <Button onClick={() => { const { username: _username, ...profileData } = profileForm; updateProfile({ data: { ...profileData, dateOfBirth: profileForm.dateOfBirth || null } as any }); }} disabled={isSaving || !user} className="rounded-xl">
                    {isSaving ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />} {t('settings.saveProfile')}
                  </Button>
                </div>
              )}

              {/* ACCOUNT SECTION */}
              {activeSection === 'account' && (
                <div className="space-y-6">
                  <div><h2 className="text-xl font-semibold mb-1">{t('settings.accountSectionTitle')}</h2><p className="text-sm text-muted-foreground">{t('settings.accountSectionDesc')}</p></div>
                  <Separator />
                  <div className="space-y-4">
                    <div>
                      <Label>{t('settings.username')}</Label>
                      <Input value={profileForm.username} onChange={e => setProfileForm(f => ({ ...f, username: e.target.value }))} className="mt-1.5 rounded-xl" />
                      <p className="text-xs text-muted-foreground mt-1.5">
                        Use 3–32 letters, numbers, or underscores. {((user as any)?.lastUsernameChangeAt && Date.now() - new Date((user as any).lastUsernameChangeAt).getTime() < 14 * 24 * 60 * 60 * 1000)
                          ? `Your next handle change is available ${new Date(new Date((user as any).lastUsernameChangeAt).getTime() + 14 * 24 * 60 * 60 * 1000).toLocaleDateString()}.`
                          : 'You can change your handle once every 14 days.'}
                      </p>
                    </div>
                    <div><Label>{t('settings.displayNameLabel', 'Display Name')}</Label><Input value={profileForm.displayName} onChange={e => setProfileForm(f => ({ ...f, displayName: e.target.value }))} className="mt-1.5 rounded-xl" /></div>
                    <Button onClick={handleSaveAccountInfo} disabled={isSavingAccountInfo} className="rounded-xl">
                      {isSavingAccountInfo ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />} Save changes
                    </Button>
                    <div className="rounded-xl border border-border/60 p-4">
                      <Label htmlFor="account-email">{t('settings.email')}</Label>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <Input id="account-email" value={user?.email ?? ''} readOnly className="min-w-0 flex-1 rounded-xl" />
                        <span className={`inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium ${Boolean((user as any)?.emailVerified) ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'}`}>
                          {Boolean((user as any)?.emailVerified) ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Clock className="w-3.5 h-3.5" />}
                          {Boolean((user as any)?.emailVerified) ? 'Verified' : 'Not verified'}
                        </span>
                      </div>
                      {!Boolean((user as any)?.emailVerified) && (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs text-muted-foreground">Verify this address to keep account recovery and important hive updates available.</p>
                          <Button variant="outline" size="sm" className="min-h-10 rounded-lg" onClick={() => void resendEmailVerification()}>Resend verification</Button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {activeSection === 'creatorTools' && (
                <div className="space-y-6">
                  <div>
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                      <div className="min-w-0">
                        <h3 className="font-medium">{t('settings.hireMeButton', 'Open to opportunities')}</h3>
                        <p className="mt-1 text-sm text-muted-foreground">{t('settings.hireMeButtonDesc', 'Show your profile in Find Talent when you are open to hiring or collaboration opportunities. This is not a service listing.')}</p>
                      </div>
                      <Switch
                        checked={creatorSettings.hireMeEnabled}
                        onCheckedChange={(checked) => setCreatorSettings((settings) => ({ ...settings, hireMeEnabled: checked }))}
                      />
                    </div>
                    <Button
                      className="mt-4 rounded-xl"
                      disabled={isSavingCreatorSettings}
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
                          toast({ title: 'Creator settings saved' });
                        } catch (error) {
                          toast({ title: error instanceof Error ? error.message : 'Could not save creator settings.', variant: 'destructive' });
                        } finally {
                          setIsSavingCreatorSettings(false);
                        }
                      }}
                    >
                      {isSavingCreatorSettings ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />}
                      Save creator settings
                    </Button>
                  </div>
                </div>
              )}

              {/* SECURITY / 2FA SECTION */}
              {activeSection === 'security' && (
                <div className="space-y-6">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.securitySectionTitle')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.securitySectionDesc')}</p>
                  </div>
                  <Separator />

                  <div className="rounded-2xl border border-border/60 p-5 space-y-4">
                    <div>
                      <h3 className="font-medium">{t('settings.changePassword')}</h3>
                      <p className="mt-1 text-sm text-muted-foreground">Choose a password you do not use elsewhere.</p>
                    </div>
                    <div className="space-y-3">
                      <div><Label>{t('settings.currentPassword')}</Label><Input type="password" autoComplete="current-password" value={passwordForm.currentPassword} onChange={e => setPasswordForm(f => ({ ...f, currentPassword: e.target.value }))} className="mt-1.5 rounded-xl" /></div>
                      <div><Label>{t('settings.newPassword')}</Label><Input type="password" autoComplete="new-password" value={passwordForm.newPassword} onChange={e => setPasswordForm(f => ({ ...f, newPassword: e.target.value }))} className="mt-1.5 rounded-xl" /></div>
                      <div><Label>{t('settings.confirmNewPassword')}</Label><Input type="password" autoComplete="new-password" value={passwordForm.confirmPassword} onChange={e => setPasswordForm(f => ({ ...f, confirmPassword: e.target.value }))} className="mt-1.5 rounded-xl" /></div>
                    </div>
                    <Button className="rounded-xl" onClick={handleChangePassword} disabled={isChangingPassword || !passwordForm.currentPassword || passwordForm.newPassword.length < 8 || !passwordForm.confirmPassword}>
                      {isChangingPassword ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Save className="w-4 h-4 me-2" />} {t('settings.changePassword')}
                    </Button>
                  </div>

                  <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-4">
                    {twofaStatusLoading ? (
                      <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading two-factor status…</div>
                    ) : twofaStatusLoadError ? (
                      <div>
                        <p role="alert" className="text-sm text-destructive">{twofaStatusLoadError}</p>
                        <Button variant="outline" className="mt-3 rounded-xl" onClick={() => void fetch2faStatus()}>Try again</Button>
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

                    {!twofaStatus?.enabled && !twofaSecret && (
                      <Button onClick={setup2fa} disabled={twofaBusy} className="rounded-xl">
                        {twofaBusy ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <KeyRound className="w-4 h-4 me-2" />}
                        {t('settings.setup2fa')}
                      </Button>
                    )}

                    {!twofaStatus?.enabled && twofaSecret && (
                      <div className="space-y-3 border-t border-border/40 pt-4">
                        <div>
                          <Label className="text-xs">{t('settings.scanSecret')}</Label>
                          <Input readOnly value={twofaSecret} className="mt-1.5 rounded-xl font-mono text-xs" />
                        </div>
                        <div>
                          <Label className="text-xs">{t('settings.enterCodeFromApp')}</Label>
                          <Input
                            value={twofaCode}
                            onChange={e => setTwofaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            inputMode="numeric"
                            maxLength={6}
                            className="mt-1.5 rounded-xl tracking-widest text-center font-mono"
                            placeholder="123456"
                          />
                        </div>
                        <Button onClick={enable2fa} disabled={twofaBusy} className="rounded-xl">
                          {twofaBusy ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : null}
                          {t('settings.verifyEnable')}
                        </Button>
                      </div>
                    )}

                    {twofaStatus?.enabled && (
                      <div className="space-y-3 border-t border-border/40 pt-4">
                        <div>
                          <Label className="text-xs">{t('settings.disableCodePrompt')}</Label>
                          <Input
                            value={twofaCode}
                            onChange={e => setTwofaCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            inputMode="numeric"
                            maxLength={6}
                            className="mt-1.5 rounded-xl tracking-widest text-center font-mono"
                            placeholder="123456"
                          />
                        </div>
                        <Button variant="destructive" onClick={disable2fa} disabled={twofaBusy} className="rounded-xl">
                          {twofaBusy ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : null}
                          {t('settings.disable2fa')}
                        </Button>
                      </div>
                    )}
                    </>}
                  </div>

                  {passkeyEnabled && <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-4">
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
                        <Button variant="outline" className="mt-3 rounded-xl" onClick={() => void fetchPasskeys()}>Try again</Button>
                      </div>
                    ) : passkeys.length === 0 ? (
                      <p className="text-xs text-muted-foreground border-t border-border/40 pt-3">{t('settings.noPasskeys')}</p>
                    ) : (
                      <div className="space-y-2 border-t border-border/40 pt-3">
                        {passkeys.map((p) => (
                          <div key={p.id} className="flex items-center justify-between text-sm">
                            <div>
                              <p className="font-medium">{p.deviceName || `Passkey #${p.id}`}</p>
                              <p className="text-[11px] text-muted-foreground">
                                {t('settings.added')} <Timestamp value={p.createdAt} mode="date" />{p.lastUsedAt && <> · {t('settings.lastUsed')} <Timestamp value={p.lastUsedAt} mode="date" /></>}
                              </p>
                            </div>
                            <Button size="sm" variant="ghost" onClick={() => removePasskey(p.id)} className="h-8 w-8 p-0 text-destructive hover:text-destructive" data-testid={`btn-remove-passkey-${p.id}`}>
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
                <div className="space-y-6">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.privacySectionTitle')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.privacySectionDesc')}</p>
                  </div>
                  <Separator />
                  {!privacyLoaded ? (
                    privacyLoadFailed ? (
                      <div className="py-6">
                        <p className="text-sm text-muted-foreground">Your saved privacy choices are unavailable right now.</p>
                        <Button className="mt-3 rounded-xl" variant="outline" onClick={() => void fetchPrivacy()}>Try again</Button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> {privacyLoading ? 'Loading your privacy settings…' : 'Preparing privacy settings…'}</div>
                    )
                  ) : (
                    <div className="space-y-6">
                      <div className="max-w-lg">
                        <Label>{t('settings.profileVisibilityLabel')}</Label>
                        <Select value={privacy.profileVisibility} onValueChange={(value) => updatePrivacy('profileVisibility', value as PrivacyPrefs['profileVisibility'])}>
                          <SelectTrigger className="mt-1.5 min-h-11 rounded-xl"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="public">Public: visible across QuillHive</SelectItem>
                            <SelectItem value="followers">Followers: visible to people who follow you</SelectItem>
                            <SelectItem value="private">Private: only you can see your profile</SelectItem>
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
                              <SelectItem value="public">{t('settings.trustVisibilityPublic', 'Everyone — including people who are not signed in')}</SelectItem>
                              <SelectItem value="followers">{t('settings.trustVisibilityFollowers', 'Followers — people who follow you')}</SelectItem>
                              <SelectItem value="mutuals">{t('settings.trustVisibilityMutuals', 'Mutuals — people you follow each other with')}</SelectItem>
                              <SelectItem value="private">{t('settings.trustVisibilityPrivate', 'Only me — nobody else')}</SelectItem>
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
                              <SelectItem value="score_level">{t('settings.trustDisplayScoreLevel', 'Score and level — e.g. Established Creator 62')}</SelectItem>
                              <SelectItem value="level_only">{t('settings.trustDisplayLevelOnly', 'Level only — e.g. Established Creator')}</SelectItem>
                              <SelectItem value="hidden">{t('settings.trustDisplayHidden', 'Hidden — no badge anywhere')}</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="rounded-lg bg-muted/30 px-3 py-2.5" data-testid="trust-visibility-preview">
                          <p className="mb-2 text-xs font-medium">{t('settings.trustPreviewTitle', 'Preview — what others see')}</p>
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
                        <p className="py-3 text-sm font-medium">Profile details</p>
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
                      {t('settings.downloadQuillhiveData')}
                    </p>
                    <Button
                      variant="outline"
                      className="rounded-xl gap-2"
                      onClick={async () => {
                        try {
                          const res = await apiFetch('/api/auth/me/export', {
                            headers: token ? { Authorization: `Bearer ${token}` } : {},
                          });
                          if (!res.ok) throw new Error(`Export failed (${res.status})`);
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
                <div className="space-y-6">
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
                      <Button className="mt-3 rounded-xl" variant="outline" onClick={() => void fetchWorkHistory()}>Try again</Button>
                    </div>
                  ) : workHistory.length === 0 ? (
                    <div className="text-center py-16 bg-muted/20 rounded-2xl border border-dashed border-border">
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
                                <Button size="sm" variant="ghost" onClick={() => openEditWork(entry)} className="h-7 w-7 p-0 rounded-lg"><Pencil className="w-3.5 h-3.5" /></Button>
                                <Button size="sm" variant="ghost" onClick={() => handleDeleteWork(entry.id)} className="h-7 w-7 p-0 rounded-lg text-destructive hover:text-destructive"><X className="w-3.5 h-3.5" /></Button>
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
                <div className="space-y-6">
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
                      <Button className="mt-3 rounded-xl" variant="outline" onClick={() => void fetchEducation()}>Try again</Button>
                    </div>
                  ) : educationHistory.length === 0 ? (
                    <div className="text-center py-16 bg-muted/20 rounded-2xl border border-dashed border-border">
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
                                <Button size="sm" variant="ghost" onClick={() => openEditEdu(entry)} className="h-7 w-7 p-0 rounded-lg"><Pencil className="w-3.5 h-3.5" /></Button>
                                <Button size="sm" variant="ghost" onClick={() => handleDeleteEdu(entry.id)} className="h-7 w-7 p-0 rounded-lg text-destructive hover:text-destructive"><X className="w-3.5 h-3.5" /></Button>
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
                <div className="space-y-6">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.notificationsSection')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.notificationsSectionDesc')}</p>
                  </div>
                  <Separator />
                  {isLoadingNotifPrefs && (
                    <div className="flex items-center gap-2 text-muted-foreground py-6"><Loader2 className="w-4 h-4 animate-spin" /> Loading preferences…</div>
                  )}
                  {!isLoadingNotifPrefs && !notifPrefs && notifPrefsLoadFailed && (
                    <div className="py-5">
                      <p className="text-sm text-muted-foreground">Your notification choices could not be loaded. Nothing has been changed.</p>
                      <Button variant="outline" className="mt-3 min-h-11 rounded-xl" onClick={() => void loadNotifPrefs()}>Try again</Button>
                    </div>
                  )}
                  {!isLoadingNotifPrefs && notifPrefs && (() => {
                    const GROUPS: Array<{ label: string; types: Array<{ key: string; label: string }> }> = [
                      { label: 'Social', types: [
                        { key: 'like', label: 'Likes on your posts' },
                        { key: 'comment', label: 'Comments on your posts' },
                        { key: 'reply', label: 'Replies to your comments' },
                        { key: 'comment_like', label: 'Likes on your comments' },
                        { key: 'follow', label: 'New followers' },
                        { key: 'mention', label: 'Mentions' },
                        { key: 'appreciation', label: 'Appreciations' },
                        { key: 'share', label: 'Shares of your posts' },
                      ]},
                      { label: 'Content & Discovery', types: [
                        { key: 'highlight', label: 'Post highlighted' },
                        { key: 'poll_vote', label: 'Poll votes' },
                        { key: 'trending', label: 'Your post is trending' },
                      ]},
                      { label: 'Messages', types: [
                        { key: 'message', label: 'Direct messages' },
                      ]},
                      { label: 'Community', types: [
                        { key: 'group_invite', label: 'Group invitations' },
                      ]},
                      { label: 'Library', types: [
                        { key: 'library_save', label: 'Someone saved your entry' },
                        { key: 'library_feature', label: 'Entry featured by admin' },
                        { key: 'library_entry', label: 'New library entries in your topics' },
                      ]},
                      { label: 'Opportunities', types: [
                        ...(creatorIncomeEnabled ? [
                          { key: 'commission_request', label: 'Commission requests' },
                          { key: 'commission_response', label: 'Commission responses' },
                        ] : []),
                        { key: 'collaboration_accepted', label: 'Collaboration accepted' },
                        { key: 'collaboration_declined', label: 'Collaboration declined' },
                        ...(creatorIncomeEnabled ? [{ key: 'skill_endorsement', label: 'Skill endorsements' }] : []),
                      ]},
                      { label: 'Growth & Milestones', types: [
                        { key: 'milestone', label: 'Milestone reached' },
                        { key: 'achievement', label: 'Achievement unlocked' },
                        { key: 'streak_milestone', label: 'Writing streak milestone' },
                        { key: 'referral_reward', label: 'Referral rewards' },
                        ...(creatorIncomeEnabled ? [{ key: 'opportunity_nudge', label: 'Opportunity nudges' }] : []),
                      ]},
                      { label: 'System', types: [
                        { key: 'system', label: 'System notifications' },
                        { key: 'admin_action', label: 'Admin actions on your account' },
                        { key: 'post_approved', label: 'Post approved' },
                        { key: 'post_rejected', label: 'Post rejected' },
                      ]},
                    ];
                    return (
                      <div className="space-y-6">
                        {GROUPS.map(group => (
                          <div key={group.label}>
                            <div className="grid grid-cols-[minmax(0,1fr)_repeat(3,44px)] sm:grid-cols-[minmax(0,1fr)_repeat(3,68px)] gap-x-1 sm:gap-x-2 items-center px-1 mb-2">
                              <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{group.label}</h4>
                              <span className="text-[10px] text-center leading-tight text-muted-foreground">In-app</span>
                              <span className="text-[10px] text-center text-muted-foreground">Push</span>
                              <span className="text-[10px] text-center text-muted-foreground">Email</span>
                            </div>
                            <div className="rounded-xl border border-border/40 divide-y divide-border/40 overflow-hidden">
                              {group.types.map(item => {
                                const p = notifPrefs[item.key] ?? { inApp: true, push: false, email: false };
                                return (
                                  <div key={item.key} className="grid grid-cols-[minmax(0,1fr)_repeat(3,44px)] sm:grid-cols-[minmax(0,1fr)_repeat(3,68px)] gap-x-1 sm:gap-x-2 items-center px-2 sm:px-4 py-3 hover:bg-muted/30 transition-colors">
                                    <span className="min-w-0 text-sm">{item.label}</span>
                                    <div className="flex justify-center"><Switch aria-label={`${item.label}: in-app`} disabled={isSavingNotifPref} checked={p.inApp} onCheckedChange={v => patchNotifPref(item.key, 'inApp', v)} /></div>
                                    <div className="flex justify-center"><Switch aria-label={`${item.label}: push`} disabled={isSavingNotifPref} checked={p.push} onCheckedChange={v => patchNotifPref(item.key, 'push', v)} /></div>
                                    <div className="flex justify-center"><Switch aria-label={`${item.label}: email`} title={item.key === 'message' ? 'Direct messages do not send email' : undefined} disabled={isSavingNotifPref || item.key === 'message'} checked={item.key === 'message' ? false : p.email} onCheckedChange={v => patchNotifPref(item.key, 'email', v)} /></div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        ))}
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
                <div className="space-y-6">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.appearanceSectionTitle')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.appearanceSectionDesc')}</p>
                  </div>
                  <Separator />
                  <div>
                    <h3 className="font-medium mb-4">{t('settings.themeSection')}</h3>
                    <div className="grid grid-cols-2 gap-4 max-w-sm">
                      <button
                        onClick={() => theme === 'dark' && toggleTheme()}
                        className={`rounded-2xl border-2 p-4 flex flex-col items-center gap-3 transition-all ${theme === 'light' ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'}`}
                      >
                        <div className="w-full h-16 bg-white rounded-xl border border-gray-200 flex items-center justify-center">
                          <Sun className="w-6 h-6 text-amber-500" />
                        </div>
                        <span className="font-medium text-sm">{t('settings.light')}</span>
                      </button>
                      <button
                        onClick={() => theme === 'light' && toggleTheme()}
                        className={`rounded-2xl border-2 p-4 flex flex-col items-center gap-3 transition-all ${theme === 'dark' ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/40'}`}
                      >
                        <div className="w-full h-16 bg-gray-900 rounded-xl border border-gray-700 flex items-center justify-center">
                          <Moon className="w-6 h-6 text-violet-400" />
                        </div>
                        <span className="font-medium text-sm">{t('settings.dark')}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* CONNECTED APPS SECTION */}
              {activeSection === 'connectedApps' && (
                <div className="space-y-6">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.connectedApps', 'Connected Apps')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.connectedAppsDesc', 'OAuth connections for signing in to QuillHive.')}</p>
                  </div>
                  <Separator />
                  <div className="rounded-2xl border border-border/60 bg-card p-5">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
                        <Link2 className="w-5 h-5 text-primary" />
                      </div>
                      <div>
                        <h3 className="font-medium">OAuth sign-in</h3>
                        <p className="text-sm text-muted-foreground mt-1">
                          Google and GitHub sign-in are available from the QuillHive login page.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {activeSection === 'language' && (
                <div className="space-y-6">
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
                  <Button className="rounded-xl" onClick={async () => {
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
                </div>
              )}

              {/* INVITE FRIENDS */}
              {activeSection === 'invites' && <InvitesSection />}

              {/* STRIKES & WARNINGS */}
              {activeSection === 'warnings' && <WarningsSection />}

              {/* BLOCKED USERS SECTION */}
              {activeSection === 'blocked' && <BlockedSection />}

              {/* BILLING & BOOSTS */}
              {activeSection === 'billing' && <BillingSection />}

              {/* API KEYS */}
              {activeSection === 'apiKeys' && user?.role === 'super_admin' && <ApiKeysSection />}

              {/* DANGER ZONE */}
              {activeSection === 'danger' && (
                <div className="space-y-6">
                  <div>
                    <h2 className="text-xl font-semibold mb-1">{t('settings.yourDataTitle')}</h2>
                    <p className="text-sm text-muted-foreground">{t('settings.deleteAccountDesc')}</p>
                  </div>
                  <Separator />

                  <div className="rounded-2xl border border-border/60 bg-card p-5">
                    <div className="flex items-start gap-3 mb-4">
                      <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
                        <Download className="w-5 h-5 text-primary" />
                      </div>
                      <div>
                        <h3 className="font-medium">{t('settings.downloadYourData')}</h3>
                        <p className="text-sm text-muted-foreground">{t('settings.downloadQuillhiveData')}</p>
                      </div>
                    </div>
                    <Button onClick={handleExportData} disabled={isExporting} variant="outline" className="rounded-xl">
                      {isExporting ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <Download className="w-4 h-4 me-2" />}
                      {t('settings.exportMyData')}
                    </Button>
                  </div>

                  <div className="bg-destructive/5 border border-destructive/20 rounded-2xl p-5 space-y-4">
                    <div className="flex items-start gap-3">
                      <div className="w-10 h-10 rounded-xl bg-destructive/10 flex items-center justify-center">
                        <AlertTriangle className="w-5 h-5 text-destructive" />
                      </div>
                      <div>
                        <h3 className="font-semibold text-destructive">{t('settings.deleteAccount')}</h3>
                        <p className="text-sm text-muted-foreground">
                          {t('settings.deleteAccountWarning')}
                        </p>
                      </div>
                    </div>
                    <div>
                      <Label className="text-xs">{t('settings.typeDeleteToConfirm')}</Label>
                      <Input
                        value={deleteConfirmText}
                        onChange={e => setDeleteConfirmText(e.target.value)}
                        className="mt-1.5 rounded-xl"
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
                      {t('settings.permanentlyDeleteAccount')}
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
        <DialogContent className="sm:max-w-lg rounded-2xl">
          <DialogHeader><DialogTitle className="font-serif text-xl flex items-center gap-2"><Briefcase className="w-5 h-5 text-primary" />{workDialog.editing ? t('settings.editWorkExperience') : t('settings.addWorkExperience')}</DialogTitle></DialogHeader>
          <div className="py-2 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><Label>{t('settings.jobTitle')} *</Label><Input value={workForm.title} onChange={e => setWorkForm(f => ({ ...f, title: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.seniorWriterPlaceholder')} /></div>
              <div><Label>{t('settings.organizationLabel')} *</Label><Input value={workForm.organization} onChange={e => setWorkForm(f => ({ ...f, organization: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.newYorkerPlaceholder')} /></div>
              <div><Label>{t('settings.startYear')} *</Label><Input type="number" value={workForm.startYear} onChange={e => setWorkForm(f => ({ ...f, startYear: Number(e.target.value) }))} className="mt-1.5 rounded-xl" min={1900} max={2100} /></div>
              <div><Label>{t('settings.endYear')} <span className="text-muted-foreground text-xs">{t('settings.endYearHint')}</span></Label><Input type="number" value={workForm.endYear} onChange={e => setWorkForm(f => ({ ...f, endYear: e.target.value }))} className="mt-1.5 rounded-xl" min={1900} max={2100} placeholder={t('settings.endYearPlaceholder')} /></div>
            </div>
            <div><Label>{t('settings.descriptionLabel')} <span className="text-muted-foreground text-xs">{t('settings.optional')}</span></Label><Textarea value={workForm.description} onChange={e => setWorkForm(f => ({ ...f, description: e.target.value }))} className="mt-1.5 rounded-xl resize-none" rows={3} placeholder={t('settings.describeRolePlaceholder')} /></div>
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
        <DialogContent className="sm:max-w-lg rounded-2xl">
          <DialogHeader><DialogTitle className="font-serif text-xl flex items-center gap-2"><GraduationCap className="w-5 h-5 text-violet-600" />{eduDialog.editing ? t('settings.editEducation') : t('settings.addEducation')}</DialogTitle></DialogHeader>
          <div className="py-2 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><Label>{t('settings.schoolLabel')} *</Label><Input value={eduForm.school} onChange={e => setEduForm(f => ({ ...f, school: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.columbiaPlaceholder')} /></div>
              <div><Label>{t('settings.degreeLabel')} *</Label><Input value={eduForm.degree} onChange={e => setEduForm(f => ({ ...f, degree: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.bachelorPlaceholder')} /></div>
              <div><Label>{t('settings.fieldOfStudy')} <span className="text-muted-foreground text-xs">{t('settings.optional')}</span></Label><Input value={eduForm.field} onChange={e => setEduForm(f => ({ ...f, field: e.target.value }))} className="mt-1.5 rounded-xl" placeholder={t('settings.creativeWritingPlaceholder')} /></div>
              <div className="grid grid-cols-2 gap-2">
                <div><Label>{t('settings.startYear')} *</Label><Input type="number" value={eduForm.startYear} onChange={e => setEduForm(f => ({ ...f, startYear: Number(e.target.value) }))} className="mt-1.5 rounded-xl" min={1900} max={2100} /></div>
                <div><Label>{t('settings.endYear')}</Label><Input type="number" value={eduForm.endYear} onChange={e => setEduForm(f => ({ ...f, endYear: e.target.value }))} className="mt-1.5 rounded-xl" min={1900} max={2100} placeholder={t('settings.endYearNowPlaceholder')} /></div>
              </div>
            </div>
            <div><Label>{t('settings.descriptionLabel')} <span className="text-muted-foreground text-xs">{t('settings.optional')}</span></Label><Textarea value={eduForm.description} onChange={e => setEduForm(f => ({ ...f, description: e.target.value }))} className="mt-1.5 rounded-xl resize-none" rows={3} placeholder={t('settings.honorsPlaceholder')} /></div>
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
      toast({ title: 'User unblocked' });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : 'Could not unblock this user.', variant: 'destructive' });
    } finally {
      setUnblockingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t('settings.blockedUsers')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.blockedUsersDesc')}</p>
      </div>
      <Separator />
      {loading ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="w-4 h-4 animate-spin" /> Loading blocked users…</div>
      ) : loadError ? (
        <div className="py-6">
          <p role="alert" className="text-sm text-destructive">{loadError}</p>
          <Button variant="outline" className="mt-3 rounded-xl" onClick={() => setRetryCount((c) => c + 1)}>Try again</Button>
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
                {unblockingId === u.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Unblock'}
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
        toast({ title: 'Could not load warnings', variant: 'destructive' });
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
    } catch {
      toast({ title: t('settings.failedToAcknowledge'), variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-6" data-testid="section-warnings">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t('strikes.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('strikes.issuedBy')}</p>
      </div>
      <Separator />
      {loading ? (
        <div className="py-8 text-center"><Loader2 className="w-6 h-6 animate-spin mx-auto text-muted-foreground" /></div>
      ) : loadError ? (
        <div className="py-6 text-center">
          <p role="alert" className="text-sm text-destructive">Warnings could not be loaded. Try again.</p>
          <Button variant="outline" className="mt-3" onClick={() => setRetryCount(count => count + 1)}>Try again</Button>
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
              <div key={s.id} className="border border-border rounded-2xl p-4 flex items-start gap-3" data-testid={`strike-row-${s.id}`}>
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
  coinsEnabled: boolean;
  referral: { code: string; shareUrl: string } | null;
  referrals: Array<{ id: number; username: string; displayName: string; joinedAt: string; trustScore: number | null; activityCount: number }>;
  totalCoins: number;
  trustCoins: number;
  referralCoins: number;
  activityCoins: number;
}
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
      if (!rewardsRes.ok) throw new Error(`Could not load referral rewards (${rewardsRes.status}).`);
      const rewards = await rewardsRes.json() as RewardsSummary;
      setSummary(rewards);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load referral rewards.');
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line */ }, []);

  const copyLink = async (url: string) => {
    try { await navigator.clipboard.writeText(url); toast({ title: t('settings.inviteLinkCopied') }); }
    catch { toast({ title: t('settings.copyFailed'), variant: 'destructive' }); }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold mb-1">{t('settings.inviteFriends')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.inviteFriendsDesc')}</p>
      </div>
      <Separator />

      {referralProgramEnabled && summary?.referral && (
        <section className="rounded-xl border border-border/70 bg-background p-5">
          <h3 className="font-semibold">Your personal referral link</h3>
          <p className="mt-1 text-sm text-muted-foreground">You have one reusable referral code. Share your link to invite creators.</p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <code className="min-w-0 flex-1 break-all rounded-lg bg-muted px-3 py-2 text-sm">{summary.referral.code}</code>
            <Button variant="outline" onClick={() => void copyLink(summary.referral!.shareUrl)}><Copy className="me-2 h-4 w-4" />Copy link</Button>
          </div>
          <p className="mt-2 break-all text-xs text-muted-foreground">{summary.referral.shareUrl}</p>
        </section>
      )}
      {!referralProgramEnabled && <p className="rounded-xl border border-muted p-4 text-sm text-muted-foreground">The referral program is currently unavailable.</p>}
      {coinsEnabled && !loading && summary && (
        <section className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-5">
          <div className="flex items-center gap-3"><Coins className="h-6 w-6 text-amber-500" /><div><p className="text-sm text-muted-foreground">Your QuillHive Coin balance</p><p className="text-2xl font-semibold tabular-nums">{summary?.totalCoins ?? 0} QHC</p></div></div>
          <p className="mt-2 text-xs text-muted-foreground">Calculated from trust score ({summary.trustCoins}), referrals ({summary.referralCoins}), and original posts/comments ({summary.activityCoins}). QuillHive Coins are platform points, not cash.</p>
        </section>
      )}
      {referralProgramEnabled && !loading && summary && (
        <section className="space-y-3">
          <div><h3 className="font-semibold">People you invited</h3><p className="text-sm text-muted-foreground">{summary?.referrals.length ?? 0} accounts joined using your referral code.</p></div>
          {!summary?.referrals.length ? <p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">No referred accounts yet. Share your link to invite creators.</p> : (
            <div className="divide-y divide-border/60 overflow-hidden rounded-xl border border-border/70">
              {summary.referrals.map(referral => <div key={referral.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0"><p className="font-medium">{referral.displayName || referral.username}</p><p className="text-xs text-muted-foreground">@{referral.username} · Joined <Timestamp value={referral.joinedAt} mode="date" /></p></div>
              </div>)}
            </div>
          )}
        </section>
      )}
      {loading && <div className="py-6 text-center text-muted-foreground"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>}
      {loadError && <div className="py-3 text-center"><p role="alert" className="text-sm text-destructive">{loadError}</p><Button variant="outline" className="mt-3" onClick={() => void load()}>Try again</Button></div>}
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
}

const PLAN_LABELS: Record<string, { label: string; amount: string }> = {
  starter:   { label: 'Starter Boost',  amount: '$5' },
  growth:    { label: 'Growth Boost',   amount: '$15' },
  spotlight: { label: 'Spotlight',      amount: '$30' },
};

function BoostStatusBadge({ status }: { status: string }) {
  if (status === 'approved')
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-900/30 px-2 py-0.5 rounded-full"><CheckCircle2 className="w-3 h-3" /> Active</span>;
  if (status === 'pending' || status === 'pending_payment')
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400 bg-amber-100 dark:bg-amber-900/30 px-2 py-0.5 rounded-full"><Clock className="w-3 h-3" /> Pending</span>;
  if (status === 'rejected')
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-900/30 px-2 py-0.5 rounded-full"><XCircle className="w-3 h-3" /> Declined</span>;
  if (status === 'expired' || status === 'completed')
    return <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded-full"><CheckCircle2 className="w-3 h-3" /> Finished</span>;
  return <span className="text-xs text-muted-foreground capitalize">{status}</span>;
}

function BillingSection() {
  const token = getStoredToken();
  const [boosts, setBoosts] = useState<BoostHistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setLoading(true);
    setLoadError(null);
    apiFetch('/api/boost/my', { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(r => {
        if (!r.ok) throw new Error(`Could not load boost history (${r.status}).`);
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
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold mb-1">Billing &amp; Boosts</h2>
        <p className="text-sm text-muted-foreground">Your boost payment history. Payments are processed securely via Flutterwave or Stripe.</p>
      </div>
      <Separator />

      {!loading && !loadError && <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <p className="text-xs text-muted-foreground mb-1">Total Boosts</p>
          <p className="text-2xl font-bold">{boosts.length}</p>
        </div>
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <p className="text-xs text-muted-foreground mb-1">Active Now</p>
          <p className="text-2xl font-bold text-emerald-500">{activeCount}</p>
        </div>
        <div className="rounded-2xl border border-border/60 bg-card p-4">
          <p className="text-xs text-muted-foreground mb-1">Total Spent</p>
          <p className="text-2xl font-bold">${totalSpent.toFixed(2)}</p>
        </div>
      </div>}

      <div>
        <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wider mb-3">Payment History</h3>
        {loading ? (
          <div className="space-y-2">
            {[1, 2, 3].map(i => <div key={i} className="h-16 rounded-2xl bg-muted animate-pulse" />)}
          </div>
        ) : loadError ? (
          <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
            <p role="alert" className="text-sm text-destructive">{loadError}</p>
            <Button variant="outline" className="mt-3" onClick={() => setRetryCount(count => count + 1)}>Try again</Button>
          </div>
        ) : boosts.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border/60 py-12 text-center">
            <Rocket className="w-10 h-10 mx-auto mb-3 text-muted-foreground/30" />
            <p className="text-sm text-muted-foreground">No boosts yet.</p>
            <p className="text-xs text-muted-foreground mt-1">Boost a post to amplify your reach.</p>
          </div>
        ) : (
          <div className="space-y-2">
            {boosts.map(b => {
              const planInfo = PLAN_LABELS[b.plan] ?? { label: b.plan, amount: '-' };
              return (
                <div key={b.id} className="flex items-center justify-between gap-3 border border-border/60 rounded-2xl px-4 py-3 bg-card">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm">{planInfo.label}</span>
                      <span className="text-xs font-semibold text-primary">{b.paidAmountCents != null ? `$${(b.paidAmountCents / 100).toFixed(2)}` : planInfo.amount}</span>
                      {b.refundStatus === 'credit_owed' && b.refundCreditCents ? (
                        <span className="text-xs font-medium text-amber-600">Refund credit ${(b.refundCreditCents / 100).toFixed(2)} owed</span>
                      ) : null}
                      <BoostStatusBadge status={b.status} />
                    </div>
                    {b.postTitle && (
                      <p className="text-xs text-muted-foreground mt-0.5 truncate">"{b.postTitle}"</p>
                    )}
                    <p className="text-xs text-muted-foreground mt-0.5">
                      <Timestamp value={b.createdAt} mode="date" />
                      {b.boostEndsAt && b.status === 'approved' && (
                        <> · ends {new Date(b.boostEndsAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</>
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

      <div className="rounded-2xl border border-border/60 bg-muted/30 p-4 text-xs text-muted-foreground space-y-1">
        <p className="font-medium text-foreground text-sm">Payment provider</p>
        <p>All payments are processed by <strong>Flutterwave</strong>. QuillHive does not store your card details.</p>
        <p>For disputes or refunds, contact <a href="mailto:support@quillhive.app" className="underline hover:text-primary">support@quillhive.app</a>.</p>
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
      if (!res.ok) throw new Error(`Could not load API keys (${res.status}).`);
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
      if (!res.ok) throw new Error('Failed');
      const data = await res.json();
      const raw = data?.data?.key || data?.key || data?.apiKey?.key || data?.rawKey;
      if (raw) setRevealedKey(raw);
      setNewKeyName('');
      await load();
      toast({ title: t('settings.apiKeyCreated') });
    } catch {
      toast({ title: t('settings.failedToCreateKey'), variant: 'destructive' });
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
      if (!res.ok) throw new Error('Failed');
      await load();
      toast({ title: t('settings.apiKeyRevoked') });
    } catch {
      toast({ title: t('settings.failedToRevokeKey'), variant: 'destructive' });
    }
  };

  const copyKey = async () => {
    if (!revealedKey) return;
    try {
      await navigator.clipboard.writeText(revealedKey);
      toast({ title: t('settings.inviteLinkCopied') });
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
      </div>
      <Separator />

      {revealedKey && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/5 p-4 space-y-3" data-testid="reveal-api-key">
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

      <div className="rounded-2xl border border-border/60 bg-card p-4 space-y-3">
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
          <Button variant="outline" className="mt-3" onClick={() => void load()}>Try again</Button>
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
