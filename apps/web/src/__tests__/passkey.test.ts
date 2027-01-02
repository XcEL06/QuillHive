import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  base64UrlToBuffer,
  bufferToBase64Url,
  humanPasskeyBrowserError,
  passkeyRpProblem,
  prepareAuthenticationOptions,
  prepareRegistrationOptions,
  rpIdMatchesHostname,
} from "@/lib/passkey";

const t = (_key: string, fallback: string) => fallback;
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

describe("passkey browser helpers", () => {
  it("round-trips base64url, including large attestation-sized buffers", () => {
    const small = new Uint8Array([0, 1, 2, 250, 251, 252]).buffer;
    expect(bufferToBase64Url(small)).toBe("AAEC-vv8");
    expect(new Uint8Array(base64UrlToBuffer("AAEC-vv8"))).toEqual(
      new Uint8Array([0, 1, 2, 250, 251, 252]),
    );
    const large = new Uint8Array(200_000).map((_, i) => i % 251).buffer;
    const encoded = bufferToBase64Url(large);
    expect(new Uint8Array(base64UrlToBuffer(encoded))).toEqual(new Uint8Array(large));
  });

  it("converts challenge and credential ids to buffers for create and get", () => {
    const registration = prepareRegistrationOptions({
      challenge: "AAEC",
      user: { id: "42", name: "emmanuel", displayName: "Emmanuel" },
      excludeCredentials: [{ id: "AAEC", type: "public-key", transports: ["internal"] }],
    });
    expect(registration.challenge).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(registration.user.id)).toBe("42");
    expect(registration.excludeCredentials[0].id).toBeInstanceOf(ArrayBuffer);

    const authentication = prepareAuthenticationOptions({
      challenge: "AAEC",
      rpId: "quillhive.pages.dev",
      allowCredentials: [{ id: "AAEC", type: "public-key" }],
    });
    expect(authentication.challenge).toBeInstanceOf(ArrayBuffer);
    expect(authentication.allowCredentials[0].id).toBeInstanceOf(ArrayBuffer);
    expect(prepareAuthenticationOptions({ challenge: "AAEC" }).allowCredentials).toEqual([]);
  });

  it("checks the RP ID against the page hostname before calling the browser", () => {
    expect(rpIdMatchesHostname("quillhive.pages.dev", "quillhive.pages.dev")).toBe(true);
    expect(rpIdMatchesHostname("example.com", "app.example.com")).toBe(true);
    expect(rpIdMatchesHostname("quillhive.pages.dev", "example.com")).toBe(false);
    expect(passkeyRpProblem("quillhive.pages.dev", "quillhive.pages.dev", t)).toBeNull();
    expect(passkeyRpProblem("quillhive.pages.dev", "example.com", t)).toContain(
      "different site address",
    );
    expect(passkeyRpProblem("localhost", "localhost", t)).toBeNull();
  });

  it("maps raw browser DOMExceptions to human sentences", () => {
    for (const name of ["NotAllowedError", "InvalidStateError", "SecurityError", "NotSupportedError", "AbortError"]) {
      const message = humanPasskeyBrowserError({ name }, t);
      expect(message).not.toContain(name);
      expect(message.length).toBeGreaterThan(20);
    }
    expect(humanPasskeyBrowserError(new Error("boom"), t)).toContain("did not finish");
  });

  it("Settings and sign-in use the shared helpers and human API errors", () => {
    const settings = read("src/pages/settings/Settings.tsx");
    const auth = read("src/pages/auth/Auth.tsx");
    expect(settings).toContain("prepareRegistrationOptions(publicKeyOptions)");
    expect(settings).toContain("humanPasskeyBrowserError(browserError, t)");
    expect(settings).not.toContain("err?.error || 'Passkey registration failed'");
    expect(auth).toContain("prepareAuthenticationOptions(publicKeyOptions)");
    expect(auth).toContain('body: JSON.stringify(identifier ? { username: identifier } : {})');
    expect(auth).not.toContain("(data.error || \"Passkey sign-in failed\")");
    // Recovery codes must be typeable at the 2FA login step.
    expect(auth).toContain("twoFactorPlaceholder");
    expect(auth).not.toContain('onChange={event => setTwoFactorCode(event.target.value.replace(/\\D/g, "").slice(0, 6))}');
  });

  it("new passkey and authenticator keys exist in all 10 locales", () => {
    const keys = [
      "settings.passkeyWrongDomain",
      "settings.passkeyCancelledOrTimedOut",
      "settings.passkeysTurnedOff",
      "settings.authenticatorSetupPending",
      "settings.authenticatorSecretUnreadable",
      "auth.passkeySignInFailed",
      "auth.twoFactorAttemptsRemaining",
      "admin.passkeysAndAuthenticator",
    ];
    for (const lang of ["en", "ar", "de", "es", "fr", "hi", "ja", "ko", "pt", "zh"]) {
      const bundle = JSON.parse(read(`public/locales/${lang}.json`));
      for (const key of keys) {
        const [section, name] = key.split(".");
        expect(bundle[section]?.[name], `${lang} ${key}`).toBeTruthy();
        expect(bundle[section][name]).not.toContain("\u2014");
      }
    }
  });
});
