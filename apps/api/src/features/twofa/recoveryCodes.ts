import { createHash, randomBytes, timingSafeEqual } from "crypto";

/**
 * Single-use 2FA recovery codes. Plaintext (e.g. "K7QX-4M2P-9TWD") is
 * shown once at generation; only SHA-256 hashes are stored. Codes are
 * compared in constant time and removed on first use.
 */

export const RECOVERY_CODE_COUNT = 10;

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L lookalikes

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): { codes: string[]; hashes: string[] } {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(12);
    const chars = [...bytes].map((byte) => ALPHABET[byte % ALPHABET.length]);
    codes.push(`${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}`);
  }
  return { codes, hashes: codes.map(hashRecoveryCode) };
}

export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");
}

/**
 * If `code` matches a stored hash, return the remaining hashes (the
 * caller persists them, consuming the code). Otherwise null.
 */
export function consumeRecoveryCode(
  hashes: string[] | null | undefined,
  code: string,
): string[] | null {
  if (!Array.isArray(hashes) || hashes.length === 0) return null;
  if (normalizeRecoveryCode(code).length < 8) return null;
  const candidate = Buffer.from(hashRecoveryCode(code), "hex");
  let matchedIndex = -1;
  hashes.forEach((hash, index) => {
    if (typeof hash !== "string") return;
    const stored = Buffer.from(hash, "hex");
    if (stored.length === candidate.length && timingSafeEqual(stored, candidate)) {
      matchedIndex = index;
    }
  });
  if (matchedIndex === -1) return null;
  return hashes.filter((_, index) => index !== matchedIndex);
}
