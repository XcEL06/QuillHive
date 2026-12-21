import { useEffect } from "react";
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

export function usePushNotifications(): void {
  const { user } = useAuthStore();
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
    if (typeof Notification === "undefined" || Notification.permission === "denied") return;

    let cancelled = false;
    (async () => {
      try {
        // apiFetch targets the API origin (the web app is served from a
        // different origin in production, where a relative /api/... URL
        // 404s) and refreshes the access token on 401.
        const keyRes = await apiFetch("/api/push/vapid-public-key");
        if (!keyRes.ok) return;
        const { publicKey } = (await keyRes.json()) as { publicKey: string | null };
        if (!publicKey || cancelled) return;

        if (Notification.permission === "default") {
          const perm = await Notification.requestPermission();
          if (perm !== "granted" || cancelled) return;
        }

        const reg = await navigator.serviceWorker.ready;
        const existing = await reg.pushManager.getSubscription();
        const sub =
          existing ??
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as string,
          }));
        if (cancelled) return;

        const json = sub.toJSON();
        if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) return;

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
        }
      } catch (error) {
        /* push is optional, never block the app */
        console.warn("[push] Setup failed", error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userId]);
}
