import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "crypto";

// Encryption at rest for TOTP secrets (users.two_factor_secret).
//
// Stored format:  enc:v1:<iv base64url>:<authTag base64url>:<ciphertext base64url>
// AES-256-GCM with a random 96-bit IV per secret and a fixed AAD, so a
// database leak alone no longer hands out working authenticator seeds.
//
// Key material, in order:
//   1. TOTP_ENCRYPTION_KEY, dedicated key. Accepted forms: 64 hex
//      chars, base64/base64url decoding to 32 bytes, or any passphrase
//      of 32+ characters (run through HKDF).
//   2. JWT_SECRET (32+ chars), HKDF-derived with a TOTP-specific info
//      string, so the encryption key is never the JWT signing key
//      itself. This keeps existing deployments working with no new env
//      var, at the cost that rotating JWT_SECRET also rotates this key.
//   3. In development/test only, the same development fallback secret
//      lib/auth uses for JWTs, so local 2FA setup works out of the box.
//
// Outside development/test with neither key configured, encryption
// throws (fail closed) rather than storing a plaintext secret.
// Decryption of a legacy plaintext secret always succeeds (passthrough)
// so accounts enrolled before this change keep signing in; callers
// rewrite it encrypted on use via encryptedTotpSecretForStorage().

const PREFIX = "enc:v1:";
const AAD = Buffer.from("quillhive:totp-secret:v1", "utf8");
const HKDF_SALT = Buffer.from("quillhive", "utf8");
const HKDF_INFO = Buffer.from("totp-secret-encryption:v1", "utf8");
// Must match the development fallback in lib/auth.ts getJwtSecret().
const DEV_FALLBACK_SECRET = "quillhive-development-jwt-secret-change-before-production";

export function isEncryptedTotpSecret(stored: string | null | undefined): boolean {
  return typeof stored === "string" && stored.startsWith(PREFIX);
}

function deriveKey(material: string): Buffer {
  return Buffer.from(hkdfSync("sha256", material, HKDF_SALT, HKDF_INFO, 32));
}

function keyFromDedicatedEnv(value: string): Buffer {
  const trimmed = value.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, "hex");
  if (/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
    const decoded = Buffer.from(trimmed, "base64url");
    if (decoded.length === 32) return decoded;
  }
  if (trimmed.length >= 32) return deriveKey(trimmed);
  throw new Error(
    "TOTP_ENCRYPTION_KEY must be 64 hex characters, base64 for 32 bytes, or a passphrase of at least 32 characters.",
  );
}

function resolveKey(env: NodeJS.ProcessEnv): Buffer {
  const dedicated = env.TOTP_ENCRYPTION_KEY;
  if (dedicated && dedicated.trim()) return keyFromDedicatedEnv(dedicated);
  const jwtSecret = env.JWT_SECRET;
  if (jwtSecret && jwtSecret.length >= 32) return deriveKey(jwtSecret);
  if (env.NODE_ENV === "development" || env.NODE_ENV === "test") {
    return deriveKey(DEV_FALLBACK_SECRET);
  }
  throw new Error(
    "TOTP_ENCRYPTION_KEY (or a JWT_SECRET of at least 32 characters) is required to store TOTP secrets encrypted.",
  );
}

export function encryptTotpSecret(
  plaintextSecret: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (isEncryptedTotpSecret(plaintextSecret)) return plaintextSecret;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", resolveKey(env), iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([
    cipher.update(plaintextSecret, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

/**
 * Returns the plaintext secret. Legacy plaintext rows pass through
 * unchanged. Throws on a malformed/tampered ciphertext or when no key
 * is configured; verification callers treat that as "code invalid".
 */
export function decryptTotpSecret(
  stored: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!isEncryptedTotpSecret(stored)) return stored;
  const parts = stored.slice(PREFIX.length).split(":");
  if (parts.length !== 3) throw new Error("Malformed encrypted TOTP secret.");
  const [iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, "base64url"));
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
    throw new Error("Malformed encrypted TOTP secret.");
  }
  const decipher = createDecipheriv("aes-256-gcm", resolveKey(env), iv);
  decipher.setAAD(AAD);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/**
 * Migrate-on-use: returns the encrypted form to persist when `stored`
 * is still legacy plaintext, or null when it is already encrypted (or
 * absent). Returns null instead of throwing when no key is configured,
 * so a missing key never breaks sign-in for legacy accounts, the row
 * simply stays plaintext until a key exists.
 */
export function encryptedTotpSecretForStorage(
  stored: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!stored || isEncryptedTotpSecret(stored)) return null;
  try {
    return encryptTotpSecret(stored, env);
  } catch {
    return null;
  }
}

export interface TotpEncryptionKeyStatus {
  configured: boolean;
  /** Where the key comes from. Names only, never key material. */
  source: "TOTP_ENCRYPTION_KEY" | "JWT_SECRET" | "development fallback" | "missing" | "invalid";
  problems: string[];
  warnings: string[];
}

/** Admin diagnostics for the TOTP encryption key (no values shown). */
export function totpEncryptionKeyStatus(
  env: NodeJS.ProcessEnv = process.env,
): TotpEncryptionKeyStatus {
  const dedicated = env.TOTP_ENCRYPTION_KEY;
  if (dedicated && dedicated.trim()) {
    try {
      keyFromDedicatedEnv(dedicated);
      return { configured: true, source: "TOTP_ENCRYPTION_KEY", problems: [], warnings: [] };
    } catch {
      return {
        configured: false,
        source: "invalid",
        problems: [
          "TOTP_ENCRYPTION_KEY is set but is not a valid key. Use 64 hex characters, base64 for 32 bytes, or a passphrase of at least 32 characters, then redeploy. Authenticator setup and codes will fail until this is fixed.",
        ],
        warnings: [],
      };
    }
  }
  if (env.JWT_SECRET && env.JWT_SECRET.length >= 32) {
    return {
      configured: true,
      source: "JWT_SECRET",
      problems: [],
      warnings: [
        "Authenticator secrets are encrypted with a key derived from JWT_SECRET. Rotating JWT_SECRET would make existing authenticator secrets unreadable; set a dedicated TOTP_ENCRYPTION_KEY before rotating.",
      ],
    };
  }
  if (env.NODE_ENV === "development" || env.NODE_ENV === "test") {
    return { configured: true, source: "development fallback", problems: [], warnings: [] };
  }
  return {
    configured: false,
    source: "missing",
    problems: [
      "No TOTP encryption key is configured. Set TOTP_ENCRYPTION_KEY (or a JWT_SECRET of at least 32 characters) on the API service, then redeploy. Authenticator setup will fail until then.",
    ],
    warnings: [],
  };
}
