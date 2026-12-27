import { useEffect, useRef } from "react";
import { useAuthStore } from "@/store/auth";
import { apiFetch } from "@/lib/api";

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const SUBSCRIBED_KEY = "quillhive:push-subscribed";

// One in-flight subscribe per page load: AppLayout remounts and React
// strict-mode double effects previously POSTed /api/push/subscribe on
// every mount.
let subscribeInFlight: Promise<boolean> | null = null;

export type PushOptInResult =
  | "subscribed"
  | "denied"
  | "unsupported"
  | "not-configured"
  | "failed";

function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    typeof Notification !== "undefined"
  );
}

async function subscribeOnce(userId: number): Promise<boolean> {
  if (subscribeInFlight) return subscribeInFlight;
  subscribeInFlight = (async () => {
    try {
      const keyRes = await apiFetch("/api/push/vapid-public-key");
      if (!keyRes.ok) return false;
      const { publicKey } = (await keyRes.json()) as { publicKey: string | null };
      if (!publicKey) return false;

      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub =
        existing ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as string,
        }));
      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return false;

      // Already registered for this exact user+endpoint: skip the POST.
      const marker = `${userId}:${json.endpoint}`;
      try {
        if (window.localStorage.getItem(SUBSCRIBED_KEY) === marker) return true;
      } catch { /* storage unavailable: fall through and POST */ }

      const subscribeRes = await apiFetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
          userAgent: navigator.userAgent,
        }),
      });
      if (!subscribeRes.ok) {
        console.warn("[push] Subscription was not saved", subscribeRes.status);
        return false;
      }
      try {
        window.localStorage.setItem(SUBSCRIBED_KEY, marker);
      } catch { /* non-fatal */ }
      return true;
    } catch (error) {
      console.warn("[push] Setup failed", error);
      return false;
    } finally {
      subscribeInFlight = null;
    }
  })();
  return subscribeInFlight;
}

/**
 * Explicit opt-in, called from a user gesture (button tap). Browsers
 * penalise permission prompts with no gesture, and users who are
 * ambushed on first load deny permanently. The mount hook below never
 * requests permission; it only re-registers an already-granted grant.
 */
export async function enablePushNotifications(userId: number): Promise<PushOptInResult> {
  if (!pushSupported()) return "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission === "default") {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return "denied";
  }
  const keyRes = await apiFetch("/api/push/vapid-public-key").catch(() => null);
  if (!keyRes || !keyRes.ok) return "not-configured";
  return (await subscribeOnce(userId)) ? "subscribed" : "failed";
}

/**
 * Remove this device's subscription server-side and locally. Must run
 * while still authenticated for the server delete to succeed — the auth
 * store's logout should await this before clearing the session
 * (flagged: auth store is messaging-owned). The mount hook also calls
 * it on the logged-in → logged-out transition as a backstop; the local
 * unsubscribe still happens even if the server call 401s, so the next
 * account on this device never receives the previous user's pushes.
 */
export async function unsubscribePushNotifications(): Promise<void> {
  if (!pushSupported()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await apiFetch("/api/push/subscribe", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => undefined);
      await sub.unsubscribe().catch(() => undefined);
    }
  } catch {
    /* push teardown is best-effort */
  } finally {
    try {
      window.localStorage.removeItem(SUBSCRIBED_KEY);
    } catch { /* non-fatal */ }
  }
}

export function usePushNotifications(): void {
  const { user } = useAuthStore();
  const userId = user?.id;
  const previousUserId = useRef<number | undefined>(undefined);

  useEffect(() => {
    const previous = previousUserId.current;
    previousUserId.current = userId;
    if (previous && !userId) {
      // Logged out: drop this device's subscription (see above).
      void unsubscribePushNotifications();
      return;
    }
    if (!userId) return;
    if (!pushSupported()) return;
    // Never prompt on mount. Only an already-granted permission is
    // (re)registered, once.
    if (Notification.permission !== "granted") return;
    void subscribeOnce(userId);
  }, [userId]);
}
