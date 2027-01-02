import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { decryptTotpSecret } from "./totpSecretCrypto";

// Standard RFC 4226/6238 TOTP: base32 secret, HMAC-SHA1, 30s step, 6 digits.
// The previous implementation used a hex secret with a home-grown SHA-256
// construction that no authenticator app can reproduce, so enabling 2FA
// from Settings always failed with "Invalid token".

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(input: string): Buffer | null {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secret: string, counter: number): string | null {
  const key = base32Decode(secret);
  if (!key || key.length === 0) return null;
  const data = Buffer.alloc(8);
  data.writeBigInt64BE(BigInt(counter));
  const hmac = createHmac("sha1", key).update(data).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, "0");
}

// Legacy (pre-fix) secrets were 40-char uppercase hex with a custom
// SHA-256 construction. Keep verifying those so anyone who somehow
// enabled 2FA with the old scheme can still disable/verify.
function legacyCode(secret: string, counter: number): string {
  const data = Buffer.alloc(8);
  data.writeBigInt64BE(BigInt(counter));
  const hmac = createHash("sha256").update(secret + data.toString("hex")).digest("hex");
  const offset = parseInt(hmac.slice(-1), 16) & 0x0f;
  const code = (parseInt(hmac.slice(offset * 2, offset * 2 + 8), 16) & 0x7fffffff) % 1_000_000;
  return code.toString().padStart(6, "0");
}

function codesEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/** Authenticator apps show codes grouped ("123 456"); accept that form. */
export function normalizeTotpCode(token: string): string {
  return token.replace(/[\s-]/g, "");
}

export function verifyTotp(storedSecret: string, token: string, nowMs = Date.now()): boolean {
  token = normalizeTotpCode(token);
  if (!/^\d{6}$/.test(token)) return false;
  // Secrets are encrypted at rest (enc:v1:...); legacy plaintext rows
  // pass through decryptTotpSecret unchanged. A tampered ciphertext or
  // a missing/wrong key is simply an invalid code, never a 500.
  let secret: string;
  try {
    secret = decryptTotpSecret(storedSecret);
  } catch {
    return false;
  }
  const counter = Math.floor(nowMs / 1000 / 30);
  const isLegacy = /^[0-9A-F]{40}$/.test(secret);
  for (let i = -1; i <= 1; i++) {
    const expected = isLegacy ? legacyCode(secret, counter + i) : totpCode(secret, counter + i);
    if (expected && codesEqual(expected, token)) return true;
  }
  return false;
}

export function otpauthUrl(secret: string, account: string, issuer = "QuillHive"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * True when the stored secret can be decrypted with the configured
 * key. False means the encryption key changed (for example JWT_SECRET
 * was rotated without TOTP_ENCRYPTION_KEY set): codes will never
 * verify, and callers must say so instead of "invalid code" forever.
 * Recovery codes still work in that state.
 */
export function totpSecretReadable(storedSecret: string | null | undefined): boolean {
  if (!storedSecret) return false;
  try {
    return decryptTotpSecret(storedSecret).length > 0;
  } catch {
    return false;
  }
}
