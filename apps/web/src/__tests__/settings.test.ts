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
    expect(settings).toContain("excludeCredentials: Array.isArray(publicKeyOptions.excludeCredentials)");
    expect(settings).toContain("id: b64uToBuf(cred.id)");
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
