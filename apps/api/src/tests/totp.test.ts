import { describe, expect, it } from "vitest";
import {
  base32Encode,
  generateTotpSecret,
  normalizeTotpCode,
  otpauthUrl,
  totpCode,
  totpSecretReadable,
  verifyTotp,
} from "../features/twofa/totp";
import { encryptTotpSecret } from "../features/twofa/totpSecretCrypto";

describe("standard TOTP (Settings 2FA)", () => {
  it("matches RFC 4226 test vectors", () => {
    // RFC 4226 secret "12345678901234567890" base32-encoded.
    const secret = base32Encode(Buffer.from("12345678901234567890", "ascii"));
    expect(secret).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(totpCode(secret, 0)).toBe("755224");
    expect(totpCode(secret, 1)).toBe("287082");
    expect(totpCode(secret, 2)).toBe("359152");
  });

  it("generates base32 secrets authenticator apps accept", () => {
    const secret = generateTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const now = Date.now();
    const code = totpCode(secret, Math.floor(now / 1000 / 30));
    expect(code).toMatch(/^\d{6}$/);
    expect(verifyTotp(secret, code!, now)).toBe(true);
    expect(verifyTotp(secret, "000000", now)).toBe(code === "000000");
  });

  it("builds an otpauth URL with SHA1/6-digit/30s parameters", () => {
    const url = otpauthUrl("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", "user@example.com");
    expect(url).toContain("otpauth://totp/QuillHive%3Auser%40example.com");
    expect(url).toContain("algorithm=SHA1");
    expect(url).toContain("digits=6");
    expect(url).toContain("period=30");
  });

  it("accepts grouped codes and checks the drift window", () => {
    const secret = generateTotpSecret();
    const now = 1_700_000_000_000;
    const counter = Math.floor(now / 1000 / 30);
    const code = totpCode(secret, counter)!;
    const grouped = `${code.slice(0, 3)} ${code.slice(3)}`;
    expect(normalizeTotpCode(grouped)).toBe(code);
    expect(verifyTotp(secret, grouped, now)).toBe(true);
    // One step of clock drift either way verifies, two steps does not.
    expect(verifyTotp(secret, totpCode(secret, counter - 1)!, now)).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, counter + 1)!, now)).toBe(true);
    expect(verifyTotp(secret, totpCode(secret, counter + 2)!, now)).toBe(
      totpCode(secret, counter + 2) === code,
    );
  });

  it("reports unreadable encrypted secrets instead of blaming the code", () => {
    const secret = generateTotpSecret();
    const encrypted = encryptTotpSecret(secret, {
      NODE_ENV: "production",
      TOTP_ENCRYPTION_KEY: "a".repeat(64),
    } as NodeJS.ProcessEnv);
    const now = Date.now();
    const code = totpCode(secret, Math.floor(now / 1000 / 30))!;
    // Current test env has no matching key, so this stored value is
    // the rotated-key state: unreadable, and codes never verify.
    if (!totpSecretReadable(encrypted)) {
      expect(verifyTotp(encrypted, code, now)).toBe(false);
    }
    expect(totpSecretReadable(secret)).toBe(true);
    expect(totpSecretReadable(null)).toBe(false);
    expect(totpSecretReadable("enc:v1:not:valid:parts")).toBe(false);
  });

  it("still verifies legacy hex secrets so old enrollments can disable 2FA", () => {
    // Legacy code computed with the pre-fix construction for counter 0.
    const { createHash } = require("crypto") as typeof import("crypto");
    const secret = "A".repeat(40);
    const data = Buffer.alloc(8);
    data.writeBigInt64BE(0n);
    const hmac = createHash("sha256").update(secret + data.toString("hex")).digest("hex");
    const offset = parseInt(hmac.slice(-1), 16) & 0x0f;
    const code = ((parseInt(hmac.slice(offset * 2, offset * 2 + 8), 16) & 0x7fffffff) % 1_000_000)
      .toString().padStart(6, "0");
    expect(verifyTotp(secret, code, 0)).toBe(true);
  });
});
