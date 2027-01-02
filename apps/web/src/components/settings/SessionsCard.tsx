import { useEffect, useState, useCallback } from 'react';
import { Timestamp } from '@/lib/postTimestamp';
import { apiFetch, clearStoredToken, getApiErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Loader2, LogOut, Monitor, MapPin } from 'lucide-react';
import { useT } from "@/lib/i18n";

type Session = {
  id: number;
  userAgent: string | null;
  ipHash: string | null;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
};

type LoginEvent = {
  id: number;
  ipHash: string | null;
  userAgent: string | null;
  country: string | null;
  timezone: string | null;
  integrityStatus: string;
  riskScore: number;
  createdAt: string;
};

interface ToastApi {
  toast: (opts: { title: string; description?: string; variant?: 'default' | 'destructive' }) => void;
}

export function SessionsCard({
  token,
  toast,
}: {
  token: string | null;
  toast: ToastApi['toast'];
}) {
  const t = useT();
  const [sessions, setSessions] = useState<Session[]>([]);
  const [events, setEvents] = useState<LoginEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [revokingOthers, setRevokingOthers] = useState(false);
  const [revokingSession, setRevokingSession] = useState<number | null>(null);

  const headers: HeadersInit = token ? { Authorization: `Bearer ${token}` } : {};

  const load = useCallback(async () => {
    if (!token) {
      // No session token: show the error/retry state instead of an empty
      // list with dead buttons.
      setLoading(false);
      setLoadError(true);
      return;
    }
    setLoading(true);
    setLoadError(false);
    try {
      const [sRes, eRes] = await Promise.all([
        apiFetch('/api/auth/sessions', { headers }),
        apiFetch('/api/auth/login-activity', { headers }),
      ]);
      if (!sRes.ok) throw new Error(await getApiErrorMessage(sRes, 'Could not load session activity.'));
      if (!eRes.ok) throw new Error(await getApiErrorMessage(eRes, 'Could not load session activity.'));
      const sessionRows = await sRes.json();
      const eventRows = await eRes.json();
      if (!Array.isArray(sessionRows) || !Array.isArray(eventRows)) throw new Error('The session activity response was invalid.');
      setSessions(sessionRows);
      setEvents(eventRows);
    } catch (error) {
      setLoadError(true);
      toast({ title: t("ui.couldNotLoadSessionActivity", "Could not load session activity"), description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  const revokeAll = async () => {
    if (!token) return;
    if (!confirm(t("ui.revokeAllDeviceSessionsThisDevice", "Revoke all device sessions? This device is included and will be signed out immediately."))) return;
    setRevoking(true);
    try {
      const res = await apiFetch('/api/auth/sessions/logout-all', { method: 'POST', headers });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not revoke sessions.'));
      const { revoked } = await res.json();
      toast({ title: t("ui.sessionsRevoked", "Sessions revoked"), description: t("settings.deviceSessionSRevokedYouWill", "{{v1}} device session(s) revoked. You will be signed out on this device too.", { v1: revoked }) });
      // This device's session is gone too: clear local credentials instead
      // of staying "signed in" with a dead token that 401s every save.
      clearStoredToken();
      window.location.href = '/login';
    } catch (error) {
      toast({ title: t("ui.couldNotRevokeSessions", "Could not revoke sessions"), description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setRevoking(false);
    }
  };

  const revokeSession = async (sessionId: number) => {
    if (!window.confirm(t("ui.revokeThisSessionThatDeviceWill", "Revoke this session? That device will need to sign in again."))) return;
    setRevokingSession(sessionId);
    try {
      const res = await apiFetch(`/api/auth/sessions/${sessionId}`, { method: 'DELETE', headers });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not revoke this session.'));
      const wasCurrent = sessions.find((session) => session.id === sessionId)?.isCurrent;
      toast({ title: t("ui.sessionRevoked", "Session revoked"), description: t("ui.thatDeviceWillNeedToSign", "That device will need to sign in again. Protected requests from that device are now rejected.") });
      if (wasCurrent) {
        clearStoredToken();
        window.location.href = '/login';
        return;
      }
      void load();
    } catch (error) {
      toast({ title: t("ui.couldNotRevokeSession", "Could not revoke session"), description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setRevokingSession(null);
    }
  };

  const revokeOthers = async () => {
    if (!token || !window.confirm(t("ui.signOutOfAllOtherDevices", "Sign out of all other devices? This device will stay signed in."))) return;
    setRevokingOthers(true);
    try {
      const res = await apiFetch('/api/auth/sessions/logout-others', { method: 'POST', headers });
      if (!res.ok) throw new Error(await getApiErrorMessage(res, 'Could not revoke other sessions.'));
      const { revoked } = await res.json();
      toast({ title: t("ui.otherSessionsRevoked", "Other sessions revoked"), description: t("settings.otherDeviceSessionSSignedOut", "{{v1}} other device session(s) signed out.", { v1: revoked }) });
      void load();
    } catch (error) {
      toast({ title: t("ui.couldNotRevokeOtherSessions", "Could not revoke other sessions"), description: error instanceof Error ? error.message : undefined, variant: 'destructive' });
    } finally {
      setRevokingOthers(false);
    }
  };

  const formatUA = (ua: string | null): string => {
    if (!ua) return t("ui.unknownDevice", "Unknown device");
    if (ua.includes('iPhone')) return 'iPhone';
    if (ua.includes('iPad')) return 'iPad';
    if (ua.includes('Android')) return 'Android';
    if (ua.includes('Macintosh')) return 'Mac';
    if (ua.includes('Windows')) return 'Windows';
    if (ua.includes('Linux')) return 'Linux';
    return ua.slice(0, 40);
  };

  if (loading) {
    return (
      <div className="rounded-2xl border border-border/60 bg-card p-5 flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" /> {t("ui.loadingSessionActivity", "Loading session activity…")}
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="rounded-2xl border border-border/60 bg-card p-5">
        <p className="text-sm text-muted-foreground">{t("ui.sessionActivityCouldNotBeLoaded", "Session activity could not be loaded. Your devices have not been changed.")}</p>
        <Button variant="outline" onClick={() => void load()} className="mt-3 min-h-11 rounded-xl">{t("common.tryAgain", "Try again")}</Button>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border/60 bg-card p-5 space-y-5">
      <div className="flex flex-col items-start justify-between gap-4 sm:flex-row">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
            <Monitor className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h3 className="font-medium">{t("ui.activeSessionsLoginActivity", "Active sessions & login activity")}</h3>
            <p className="text-sm text-muted-foreground">
              {t("ui.reviewRecentLoginsAndSignOut", "Review recent logins and sign out of devices you don't recognize.")}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={revokeOthers} disabled={revokingOthers || sessions.every(session => session.isCurrent)} className="min-h-11 rounded-xl">
            {revokingOthers ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <LogOut className="w-4 h-4 me-2" />}
            {t("ui.signOutOtherDevices", "Sign out other devices")}
          </Button>
          <Button variant="outline" onClick={revokeAll} disabled={revoking || sessions.length === 0} className="min-h-11 rounded-xl">
            {revoking ? <Loader2 className="w-4 h-4 me-2 animate-spin" /> : <LogOut className="w-4 h-4 me-2" />}
            {t("ui.revokeAllSessions", "Revoke all sessions")}
          </Button>
        </div>
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
          {t("ui.activeSessions", "Active sessions")}
        </h4>
        {sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("ui.noActiveSessionsOnRecord", "No active sessions on record.")}</p>
        ) : (
          <ul className="divide-y divide-border/40">
            {sessions.map((s) => (
              <li key={s.id} className="py-3 flex items-center justify-between gap-3 text-sm">
                <div>
                  <p className="font-medium">{formatUA(s.userAgent)}{s.isCurrent ? t("ui.thisDevice", "· This device") : ''}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("ui.started", "Started")} <Timestamp value={s.createdAt} mode="datetime" />
                    {s.ipHash ? ` · ${s.ipHash}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-xs text-muted-foreground hidden sm:inline">
                    {t("settings.expires", "Expires")} {new Date(s.expiresAt).toLocaleDateString()}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void revokeSession(s.id)}
                    disabled={revokingSession === s.id}
                    aria-label={t("ui.revokeSession", "Revoke {{v1}} session", { v1: formatUA(s.userAgent) })}
                  >
                    {revokingSession === s.id ? <Loader2 className="w-4 h-4 animate-spin" /> : t("settings.revoke", "Revoke")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
          {t("ui.recentLogins", "Recent logins")}
        </h4>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("ui.noLoginActivityYet", "No login activity yet.")}</p>
        ) : (
          <ul className="divide-y divide-border/40">
            {events.map((e) => (
              <li key={e.id} className="py-2.5 flex items-center justify-between text-sm">
                <div>
                  <p className="font-medium">{formatUA(e.userAgent)}</p>
                  <p className="text-xs text-muted-foreground flex items-center gap-1">
                    {e.country && (
                      <>
                        <MapPin className="w-3 h-3" />
                        {e.country}
                      </>
                    )}
                    {e.country && e.ipHash ? ' · ' : ''}
                    {e.ipHash || ''}
                  </p>
                </div>
                <div className="text-end">
                  <p className="text-xs text-muted-foreground">
                    <Timestamp value={e.createdAt} mode="datetime" />
                  </p>
                  {e.integrityStatus !== 'normal' && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600">
                      {e.integrityStatus}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
