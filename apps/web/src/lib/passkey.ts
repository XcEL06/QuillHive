/**
 * Shared passkey (WebAuthn) browser helpers for Settings and sign-in.
 *
 * The browser throws raw DOMExceptions for most failures
 * (SecurityError when the RP ID is not a suffix of the page origin,
 * NotAllowedError for cancel/timeout/no credential, InvalidStateError
 * when the passkey already exists). None of that may reach the screen:
 * map everything to a sentence a person can act on.
 */

export function base64UrlToBuffer(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export function bufferToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // Chunked: spreading a large attestation object into fromCharCode
  // overflows the call stack on some platforms.
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function passkeysSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "credentials" in navigator &&
    typeof window.PublicKeyCredential !== "undefined"
  );
}

/** True when rpId is the hostname itself or a parent domain of it. */
export function rpIdMatchesHostname(rpId: string, hostname: string): boolean {
  const rp = rpId.toLowerCase().replace(/\.$/, "");
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === rp || host.endsWith(`.${rp}`);
}

type Translate = (key: string, fallback: string) => string;

/**
 * Preflight: if the server RP ID cannot work on this hostname, the
 * browser would throw a raw SecurityError. Explain instead, naming
 * both domains so an admin can fix APP_URL / PASSKEY_RP_ID.
 */
export function passkeyRpProblem(rpId: unknown, hostname: string, t: Translate): string | null {
  if (typeof rpId !== "string" || !rpId) return null;
  if (hostname === "localhost" || hostname === "127.0.0.1") return null;
  if (rpIdMatchesHostname(rpId, hostname)) return null;
  return t(
    "settings.passkeyWrongDomain",
    "Passkeys are set up for a different site address, so they cannot be used here. An admin needs to check the site address settings.",
  );
}

/** Human message for a browser WebAuthn failure. */
export function humanPasskeyBrowserError(error: unknown, t: Translate): string {
  const name =
    error && typeof error === "object" && "name" in error
      ? String((error as { name: unknown }).name)
      : "";
  switch (name) {
    case "NotAllowedError":
      return t(
        "settings.passkeyCancelledOrTimedOut",
        "The passkey prompt was cancelled, timed out, or no passkey was found on this device. Try again, or sign in another way.",
      );
    case "InvalidStateError":
      return t(
        "settings.passkeyAlreadyOnDevice",
        "This device already has a passkey for this account.",
      );
    case "SecurityError":
      return t(
        "settings.passkeyWrongDomain",
        "Passkeys are set up for a different site address, so they cannot be used here. An admin needs to check the site address settings.",
      );
    case "NotSupportedError":
      return t(
        "settings.passkeyNotSupportedDevice",
        "This device or browser does not support passkeys. Try a newer browser or another device.",
      );
    case "AbortError":
      return t(
        "settings.passkeyCancelledOrTimedOut",
        "The passkey prompt was cancelled, timed out, or no passkey was found on this device. Try again, or sign in another way.",
      );
    default:
      return t(
        "settings.passkeyGenericFailure",
        "The passkey step did not finish. Try again.",
      );
  }
}

interface CredentialDescriptor {
  id: string;
  type?: string;
  transports?: string[];
}

function prepareDescriptors(list: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(list)) return [];
  return (list as CredentialDescriptor[]).map((cred) => ({
    ...cred,
    id: base64UrlToBuffer(cred.id),
    type: "public-key",
  }));
}

/** Server registration options -> navigator.credentials.create options. */
export function prepareRegistrationOptions(publicKeyOptions: any): any {
  return {
    ...publicKeyOptions,
    challenge: base64UrlToBuffer(publicKeyOptions.challenge),
    user: {
      ...publicKeyOptions.user,
      id: new TextEncoder().encode(String(publicKeyOptions.user.id)),
    },
    excludeCredentials: prepareDescriptors(publicKeyOptions.excludeCredentials),
  };
}

/** Server authentication options -> navigator.credentials.get options. */
export function prepareAuthenticationOptions(publicKeyOptions: any): any {
  return {
    ...publicKeyOptions,
    challenge: base64UrlToBuffer(publicKeyOptions.challenge),
    allowCredentials: prepareDescriptors(publicKeyOptions.allowCredentials),
  };
}
