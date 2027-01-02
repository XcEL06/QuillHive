import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const settings = read("src/pages/settings/Settings.tsx");
const theme = read("src/hooks/use-theme.ts");

describe("settings surface wiring", () => {
  it("uses the notification registry, grouped masters, quiet hours, reset and push status", () => {
    expect(settings).toContain("notifRegistry.filter");
    expect(settings).toContain("creatorIncomeEnabled || !entry.earningsOnly");
    expect(settings).toContain("patchNotifGroup(eligible.map");
    expect(settings).toContain("entry.unavailableChannels?.includes(channel.key)");
    expect(settings).toContain("entry.forcedChannels?.includes(channel.key)");
    expect(settings).toContain("Quiet hours");
    expect(settings).toContain("held and are not resent later");
    expect(settings).toContain("Reset to defaults");
    expect(settings).toContain("Enable push on this device");
    expect(settings).not.toContain("const GROUPS: Array<{ label: string; types:");
  });

  it("wires connected accounts, set-password, email change and last-login protection", () => {
    expect(settings).toContain("/api/auth/oauth/accounts");
    expect(settings).toContain("linkProvider(provider.provider)");
    expect(settings).toContain("unlinkProvider(provider.provider)");
    expect(settings).toContain("only way to sign in");
    expect(settings).toContain("Set a password");
    expect(settings).toContain("handleSetPassword");
    expect(settings).toContain("Change email");
    expect(settings).toContain("Confirmation pending for");
    expect(settings).toContain("connect_error");
  });

  it("renders 2FA QR/recovery codes and converts passkey excludeCredentials to buffers", () => {
    expect(settings).toContain("QRCode.toDataURL(data.otpauthUrl");
    expect(settings).toContain("twofaQrDataUrl");
    expect(settings).toContain("Save these recovery codes now");
    expect(settings).toContain("Generate new recovery codes");
    // Credential ids are converted to buffers in lib/passkey
    // (prepareRegistrationOptions), covered by passkey.test.ts.
    expect(settings).toContain("prepareRegistrationOptions(publicKeyOptions)");
  });

  it("covers muted users, appearance system, dirty state and validation counters", () => {
    expect(settings).toContain("function MutedSection()");
    expect(settings).toContain("/api/blocks/muted");
    expect(settings).toContain("/api/blocks/mute/${id}");
    expect(settings).toContain("value: 'system' as const");
    expect(settings).toContain("aria-pressed={selected}");
    expect(settings).toContain("<DirtyBadge dirty={profileDirty} />");
    expect(settings).toContain("<DirtyBadge dirty={accountDirty} />");
    expect(settings).toContain("<CharCounter value={profileForm.bio} max={1000} />");
    expect(settings).toContain('min="1900-01-01"');
    expect(settings).toContain("Usernames are unique regardless of capitalisation");
    expect(theme).toContain("prefers-color-scheme: dark");
    expect(theme).toContain("preference: ThemePreference");
  });

  it("shows payouts only with balance/requests and honest billing/deletion copy", () => {
    expect(settings).toContain("/api/payments/earnings/balance");
    expect(settings).toContain("withdrawRequests.length > 0");
    expect(settings).toContain("no automated payout provider");
    expect(settings).toContain("earningsEnabled && balances.some");
    expect(settings).toContain("US$");
    expect(settings).toContain('href="/support"');
    expect(settings).not.toContain("support@quillhive.app");
    expect(settings).toContain("Deactivate account");
    expect(settings).toContain("Delete after 30 days (recommended)");
    expect(settings).toContain("Delete immediately");
    expect(settings).toContain("anonymised form");
  });
});

describe("settings shell (original feel, Facebook/LinkedIn pattern)", () => {
  it("has the eight categories mapping every existing section exactly once", () => {
    for (const cat of ["'account'", "'privacy'", "'notifications'", "'security'", "'appearance'", "'language'", "'payments'", "'data'"]) {
      expect(settings).toContain(`id: ${cat},`);
    }
    const groupsBlock = [...settings.matchAll(/sections: \[([^\]]+)\]/g)].map((m) => m[1]).join(",");
    for (const id of ["profile", "account", "connectedApps", "creatorTools", "experience", "education", "invites",
      "privacy", "blocked", "muted", "notifications", "security", "sessions", "warnings", "apiKeys",
      "appearance", "language", "billing", "danger"]) {
      expect(groupsBlock.split(`'${id}'`).length - 1, id).toBe(1);
    }
  });

  it("restores serif title/tagline and adds profile header, search, rows, mobile list-to-detail", () => {
    expect(settings).toContain('text-3xl font-serif font-bold');
    expect(settings).toContain("Your quill is your voice. Your hive is where it grows.");
    expect(settings).toContain('data-testid="settings-profile-header"');
    expect(settings).toContain('data-testid="settings-search"');
    expect(settings).toContain("visibleGroups");
    expect(settings).toContain("No settings match");
    expect(settings).toContain("settings-row-${section.id}");
    expect(settings).toContain("mobileDetailOpen");
    expect(settings).toContain("All settings");
    // Hash deep-links preserved, and opening one lands in the detail.
    expect(settings).toContain("sectionFromHash()");
    expect(settings).toContain("window.location.hash.length > 1");
    expect(settings).toContain("}#${section}`");
  });

  it("row values are real state, not fake toggles", () => {
    expect(settings).toContain("value: user?.email || undefined");
    expect(settings).toContain("twofaStatus.enabled ? '2FA on' : '2FA off'");
    expect(settings).toContain("quietHoursSaved?.enabled ? 'Quiet hours on' : undefined");
    expect(settings).toContain("value: languageName");
  });
});
