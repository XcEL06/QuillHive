import { describe, expect, it } from "vitest";
import { base32Encode, generateTotpSecret, otpauthUrl, totpCode, verifyTotp } from "../features/twofa/totp";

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
