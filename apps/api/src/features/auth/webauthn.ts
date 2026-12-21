import { createHash, createPublicKey, createVerify, timingSafeEqual, verify as cryptoVerify } from "crypto";

// Real WebAuthn verification implemented with node:crypto (no
// @simplewebauthn dependency available in this repo).
//
// Supported:
//   - Registration attestation formats: "none" and "packed" self-
//     attestation (no x5c). Certificate-chain formats (packed with x5c,
//     fido-u2f, tpm, android-key, android-safetynet, apple) are rejected
//     with an explicit unsupported-format error rather than accepted
//     unverified.
//   - Credential key algorithms: ES256 (-7), ES384 (-35), ES512 (-36),
//     EdDSA/Ed25519 (-8), RS256 (-257), RS384 (-258), RS512 (-259).
//   - Authentication: challenge, origin, RP ID hash, user-presence (and
//     optionally user-verification) flags, signature over
//     authenticatorData || SHA-256(clientDataJSON), and the signature
//     counter clone check (synced passkeys reporting 0 are accepted).
//
// Stored credential public keys are the raw COSE_Key bytes from the
// attestation, base64url-encoded with a "cose-v1:" prefix so legacy rows
// (client-supplied, unverified) can be told apart and refused.

export class WebAuthnError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WebAuthnError";
    this.code = code;
  }
}

// ─── Minimal CBOR decoder ────────────────────────────────────────────────────
// Returns JS values: numbers, strings, Buffers (byte strings), arrays,
// Maps (integer or string keys), booleans, null. Only what WebAuthn
// attestation objects and COSE keys need, but handles indefinite lengths,
// tags, and half/single/double floats for completeness.

export function decodeCbor(buffer: Buffer, offset = 0): { value: unknown; bytesRead: number } {
  let pos = offset;

  function readByte(): number {
    if (pos >= buffer.length) throw new WebAuthnError("invalid_cbor", "Unexpected end of CBOR data");
    return buffer[pos++]!;
  }
  function readBytes(count: number): Buffer {
    if (pos + count > buffer.length) throw new WebAuthnError("invalid_cbor", "Unexpected end of CBOR data");
    const slice = buffer.subarray(pos, pos + count);
    pos += count;
    return Buffer.from(slice);
  }
  function readArgument(additional: number): number | null {
    // Returns null for indefinite length (31).
    if (additional < 24) return additional;
    if (additional === 24) return readByte();
    if (additional === 25) return readBytes(2).readUInt16BE(0);
    if (additional === 26) return readBytes(4).readUInt32BE(0);
    if (additional === 27) {
      const value = readBytes(8).readBigUInt64BE(0);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new WebAuthnError("invalid_cbor", "CBOR integer too large");
      }
      return Number(value);
    }
    if (additional === 31) return null;
    throw new WebAuthnError("invalid_cbor", `Reserved CBOR additional info ${additional}`);
  }

  function decode(): unknown {
    const initial = readByte();
    const major = initial >> 5;
    const additional = initial & 0x1f;

    switch (major) {
      case 0: {
        const value = readArgument(additional);
        if (value === null) throw new WebAuthnError("invalid_cbor", "Indefinite unsigned int");
        return value;
      }
      case 1: {
        const value = readArgument(additional);
        if (value === null) throw new WebAuthnError("invalid_cbor", "Indefinite negative int");
        return -1 - value;
      }
      case 2:
      case 3: {
        const length = readArgument(additional);
        if (length === null) {
          // Indefinite-length string: chunks until break (0xff).
          const chunks: Buffer[] = [];
          for (;;) {
            if (pos >= buffer.length) throw new WebAuthnError("invalid_cbor", "Unterminated indefinite string");
            if (buffer[pos] === 0xff) {
              pos += 1;
              break;
            }
            const chunk = decode();
            if (major === 2 && Buffer.isBuffer(chunk)) chunks.push(chunk);
            else if (major === 3 && typeof chunk === "string") chunks.push(Buffer.from(chunk, "utf8"));
            else throw new WebAuthnError("invalid_cbor", "Invalid indefinite string chunk");
          }
          const joined = Buffer.concat(chunks);
          return major === 2 ? joined : joined.toString("utf8");
        }
        const bytes = readBytes(length);
        return major === 2 ? bytes : bytes.toString("utf8");
      }
      case 4: {
        const length = readArgument(additional);
        const items: unknown[] = [];
        if (length === null) {
          for (;;) {
            if (pos >= buffer.length) throw new WebAuthnError("invalid_cbor", "Unterminated indefinite array");
            if (buffer[pos] === 0xff) {
              pos += 1;
              break;
            }
            items.push(decode());
          }
        } else {
          for (let i = 0; i < length; i += 1) items.push(decode());
        }
        return items;
      }
      case 5: {
        const length = readArgument(additional);
        const map = new Map<unknown, unknown>();
        const readEntry = () => {
          const key = decode();
          const value = decode();
          map.set(key, value);
        };
        if (length === null) {
          for (;;) {
            if (pos >= buffer.length) throw new WebAuthnError("invalid_cbor", "Unterminated indefinite map");
            if (buffer[pos] === 0xff) {
              pos += 1;
              break;
            }
            readEntry();
          }
        } else {
          for (let i = 0; i < length; i += 1) readEntry();
        }
        return map;
      }
      case 6: {
        // Tag: skip the tag number, decode the tagged value.
        readArgument(additional);
        return decode();
      }
      case 7: {
        if (additional === 20) return false;
        if (additional === 21) return true;
        if (additional === 22) return null;
        if (additional === 23) return undefined;
        if (additional === 24) {
          readByte();
          return undefined; // Simple value we do not model.
        }
        if (additional === 25) {
          const half = readBytes(2).readUInt16BE(0);
          const sign = (half >> 15) & 1;
          const exponent = (half >> 10) & 0x1f;
          const fraction = half & 0x3ff;
          if (exponent === 0) return (sign ? -1 : 1) * (fraction / 1024) * 2 ** -14;
          if (exponent === 31) return fraction ? NaN : (sign ? -Infinity : Infinity);
          return (sign ? -1 : 1) * (1 + fraction / 1024) * 2 ** (exponent - 15);
        }
        if (additional === 26) return readBytes(4).readFloatBE(0);
        if (additional === 27) return readBytes(8).readDoubleBE(0);
        throw new WebAuthnError("invalid_cbor", `Unsupported CBOR simple value ${additional}`);
      }
      default:
        throw new WebAuthnError("invalid_cbor", `Unsupported CBOR major type ${major}`);
    }
  }

  const value = decode();
  return { value, bytesRead: pos - offset };
}

// ─── COSE key handling ───────────────────────────────────────────────────────

const ALG_HASH: Record<number, string | null> = {
  [-7]: "sha256", // ES256
  [-35]: "sha384", // ES384
  [-36]: "sha512", // ES512
  [-257]: "sha256", // RS256
  [-258]: "sha384", // RS384
  [-259]: "sha512", // RS512
  [-8]: null, // EdDSA (pure Ed25519, no pre-hash)
};

export function coseKeyToJwk(cose: Map<unknown, unknown>): { jwk: Record<string, string>; alg: number } {
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (typeof alg !== "number" || !(alg in ALG_HASH)) {
    throw new WebAuthnError("unsupported_alg", `Unsupported credential algorithm ${String(alg)}`);
  }
  const b64u = (value: unknown): string => {
    if (!Buffer.isBuffer(value) || value.length === 0) {
      throw new WebAuthnError("invalid_key", "COSE key is missing a required parameter");
    }
    return value.toString("base64url");
  };

  if (kty === 2) {
    // EC2
    const crv = cose.get(-1);
    const curveName = crv === 1 ? "P-256" : crv === 2 ? "P-384" : crv === 3 ? "P-521" : null;
    if (!curveName) throw new WebAuthnError("unsupported_curve", `Unsupported EC curve ${String(crv)}`);
    return { alg, jwk: { kty: "EC", crv: curveName, x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) } };
  }
  if (kty === 3) {
    // RSA
    return { alg, jwk: { kty: "RSA", n: b64u(cose.get(-1)), e: b64u(cose.get(-2)) } };
  }
  if (kty === 1) {
    // OKP (Ed25519)
    if (cose.get(-1) !== 6) {
      throw new WebAuthnError("unsupported_curve", "Only Ed25519 OKP keys are supported");
    }
    return { alg, jwk: { kty: "OKP", crv: "Ed25519", x: b64u(cose.get(-2)) } };
  }
  throw new WebAuthnError("unsupported_kty", `Unsupported COSE key type ${String(kty)}`);
}

function verifySignature(alg: number, jwk: Record<string, string>, data: Buffer, signature: Buffer): boolean {
  try {
    const key = createPublicKey({ key: jwk as never, format: "jwk" });
    const hash = ALG_HASH[alg];
    if (hash === null) {
      return cryptoVerify(null, data, key, signature);
    }
    const verifier = createVerify(hash);
    verifier.update(data);
    verifier.end();
    // WebAuthn ECDSA signatures are ASN.1 DER, which is Node's default.
    return verifier.verify(key, signature);
  } catch {
    return false;
  }
}

// ─── clientDataJSON + authenticatorData ─────────────────────────────────────

export interface ClientDataExpectation {
  type: "webauthn.create" | "webauthn.get";
  challenge: string; // base64url, as issued
  allowedOrigins: string[];
  allowLocalhostOrigin?: boolean;
}

export function verifyClientData(clientDataJSON: Buffer, expected: ClientDataExpectation): void {
  let parsed: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    parsed = JSON.parse(clientDataJSON.toString("utf8")) as typeof parsed;
  } catch {
    throw new WebAuthnError("invalid_client_data", "clientDataJSON is not valid JSON");
  }
  if (parsed.type !== expected.type) {
    throw new WebAuthnError("invalid_client_data", `Expected ${expected.type}`);
  }
  if (typeof parsed.challenge !== "string") {
    throw new WebAuthnError("invalid_client_data", "Missing challenge");
  }
  const provided = Buffer.from(parsed.challenge);
  const wanted = Buffer.from(expected.challenge);
  if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) {
    throw new WebAuthnError("challenge_mismatch", "Challenge does not match");
  }
  if (parsed.crossOrigin === true) {
    throw new WebAuthnError("cross_origin", "Cross-origin WebAuthn is not allowed");
  }
  const origin = typeof parsed.origin === "string" ? parsed.origin : "";
  const localhostOk =
    expected.allowLocalhostOrigin === true &&
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (!localhostOk && !expected.allowedOrigins.includes(origin)) {
    throw new WebAuthnError("origin_mismatch", `Origin ${origin} is not allowed for passkeys`);
  }
}

export interface ParsedAuthenticatorData {
  rpIdHash: Buffer;
  userPresent: boolean;
  userVerified: boolean;
  backupEligible: boolean;
  backedUp: boolean;
  attestedCredentialData: boolean;
  extensionData: boolean;
  signCount: number;
  credentialId?: Buffer;
  credentialPublicKeyCose?: Buffer;
  credentialPublicKey?: Map<unknown, unknown>;
}

export function parseAuthenticatorData(authData: Buffer): ParsedAuthenticatorData {
  if (authData.length < 37) {
    throw new WebAuthnError("invalid_auth_data", "authenticatorData is too short");
  }
  const flags = authData[32]!;
  const parsed: ParsedAuthenticatorData = {
    rpIdHash: Buffer.from(authData.subarray(0, 32)),
    userPresent: (flags & 0x01) !== 0,
    userVerified: (flags & 0x04) !== 0,
    backupEligible: (flags & 0x08) !== 0,
    backedUp: (flags & 0x10) !== 0,
    attestedCredentialData: (flags & 0x40) !== 0,
    extensionData: (flags & 0x80) !== 0,
    signCount: authData.readUInt32BE(33),
  };
  let offset = 37;
  if (parsed.attestedCredentialData) {
    if (authData.length < offset + 18) {
      throw new WebAuthnError("invalid_auth_data", "Truncated attested credential data");
    }
    offset += 16; // AAGUID
    const credentialIdLength = authData.readUInt16BE(offset);
    offset += 2;
    if (authData.length < offset + credentialIdLength) {
      throw new WebAuthnError("invalid_auth_data", "Truncated credential ID");
    }
    parsed.credentialId = Buffer.from(authData.subarray(offset, offset + credentialIdLength));
    offset += credentialIdLength;
    const { value, bytesRead } = decodeCbor(authData, offset);
    if (!(value instanceof Map)) {
      throw new WebAuthnError("invalid_auth_data", "Credential public key is not a COSE map");
    }
    parsed.credentialPublicKey = value;
    parsed.credentialPublicKeyCose = Buffer.from(authData.subarray(offset, offset + bytesRead));
    offset += bytesRead;
  }
  return parsed;
}

function checkCommon(
  authData: Buffer,
  parsed: ParsedAuthenticatorData,
  rpId: string,
  requireUserVerification: boolean,
): void {
  const expectedHash = createHash("sha256").update(rpId).digest();
  if (!timingSafeEqual(parsed.rpIdHash, expectedHash)) {
    throw new WebAuthnError("rp_id_mismatch", "RP ID hash does not match");
  }
  if (!parsed.userPresent) {
    throw new WebAuthnError("user_not_present", "User presence flag is not set");
  }
  if (requireUserVerification && !parsed.userVerified) {
    throw new WebAuthnError("user_not_verified", "User verification is required");
  }
  void authData;
}

// ─── Registration ────────────────────────────────────────────────────────────

export interface RegistrationInput {
  attestationObject: Buffer;
  clientDataJSON: Buffer;
  challenge: string;
  rpId: string;
  allowedOrigins: string[];
  allowLocalhostOrigin?: boolean;
  requireUserVerification?: boolean;
}

export interface RegistrationResult {
  credentialId: string; // base64url
  /** Value to persist in passkeys.public_key. */
  storedPublicKey: string;
  counter: number;
  userVerified: boolean;
}

export const STORED_PUBLIC_KEY_PREFIX = "cose-v1:";

export function verifyRegistration(input: RegistrationInput): RegistrationResult {
  verifyClientData(input.clientDataJSON, {
    type: "webauthn.create",
    challenge: input.challenge,
    allowedOrigins: input.allowedOrigins,
    allowLocalhostOrigin: input.allowLocalhostOrigin,
  });

  const { value } = decodeCbor(input.attestationObject);
  if (!(value instanceof Map)) {
    throw new WebAuthnError("invalid_attestation", "attestationObject is not a CBOR map");
  }
  const fmt = value.get("fmt");
  const attStmt = value.get("attStmt");
  const authData = value.get("authData");
  if (!Buffer.isBuffer(authData)) {
    throw new WebAuthnError("invalid_attestation", "attestationObject has no authData");
  }
  const parsed = parseAuthenticatorData(authData);
  checkCommon(authData, parsed, input.rpId, input.requireUserVerification === true);
  if (!parsed.attestedCredentialData || !parsed.credentialId || !parsed.credentialPublicKeyCose || !parsed.credentialPublicKey) {
    throw new WebAuthnError("invalid_attestation", "Registration is missing attested credential data");
  }
  // Validate the key is a supported algorithm/curve before storing it.
  const { jwk, alg } = coseKeyToJwk(parsed.credentialPublicKey);

  if (fmt === "none") {
    // No attestation statement to verify; the credential key itself is
    // what later authentication signatures are checked against.
  } else if (fmt === "packed" && attStmt instanceof Map && !attStmt.has("x5c")) {
    // Packed self-attestation: signature by the credential key over
    // authData || SHA-256(clientDataJSON).
    const sig = attStmt.get("sig");
    const attAlg = attStmt.get("alg");
    if (!Buffer.isBuffer(sig) || attAlg !== alg) {
      throw new WebAuthnError("invalid_attestation", "Packed self-attestation is malformed");
    }
    const clientDataHash = createHash("sha256").update(input.clientDataJSON).digest();
    const signed = Buffer.concat([authData, clientDataHash]);
    if (!verifySignature(alg, jwk, signed, sig)) {
      throw new WebAuthnError("invalid_attestation", "Packed self-attestation signature is invalid");
    }
  } else {
    throw new WebAuthnError(
      "unsupported_attestation_format",
      `Attestation format ${String(fmt)} is not supported; register with attestation "none"`,
    );
  }

  return {
    credentialId: parsed.credentialId.toString("base64url"),
    storedPublicKey: STORED_PUBLIC_KEY_PREFIX + parsed.credentialPublicKeyCose.toString("base64url"),
    counter: parsed.signCount,
    userVerified: parsed.userVerified,
  };
}

// ─── Authentication ──────────────────────────────────────────────────────────

export interface AuthenticationInput {
  authenticatorData: Buffer;
  clientDataJSON: Buffer;
  signature: Buffer;
  /** passkeys.public_key value; must carry the cose-v1: prefix. */
  storedPublicKey: string;
  storedCounter: number;
  challenge: string;
  rpId: string;
  allowedOrigins: string[];
  allowLocalhostOrigin?: boolean;
  requireUserVerification?: boolean;
}

export interface AuthenticationResult {
  newCounter: number;
  userVerified: boolean;
}

export function verifyAuthentication(input: AuthenticationInput): AuthenticationResult {
  if (!input.storedPublicKey.startsWith(STORED_PUBLIC_KEY_PREFIX)) {
    throw new WebAuthnError(
      "passkey_reregister_required",
      "This passkey was registered before signature verification existed and must be re-registered",
    );
  }
  verifyClientData(input.clientDataJSON, {
    type: "webauthn.get",
    challenge: input.challenge,
    allowedOrigins: input.allowedOrigins,
    allowLocalhostOrigin: input.allowLocalhostOrigin,
  });

  const parsed = parseAuthenticatorData(input.authenticatorData);
  checkCommon(input.authenticatorData, parsed, input.rpId, input.requireUserVerification === true);

  const coseBytes = Buffer.from(
    input.storedPublicKey.slice(STORED_PUBLIC_KEY_PREFIX.length),
    "base64url",
  );
  const { value } = decodeCbor(coseBytes);
  if (!(value instanceof Map)) {
    throw new WebAuthnError("invalid_key", "Stored credential public key is corrupt");
  }
  const { jwk, alg } = coseKeyToJwk(value);

  const clientDataHash = createHash("sha256").update(input.clientDataJSON).digest();
  const signed = Buffer.concat([input.authenticatorData, clientDataHash]);
  if (!verifySignature(alg, jwk, signed, input.signature)) {
    throw new WebAuthnError("invalid_signature", "Passkey signature verification failed");
  }

  // Clone detection: a non-zero counter must strictly increase. Synced
  // passkeys commonly report 0 forever, which is accepted.
  if (parsed.signCount !== 0 && input.storedCounter !== 0 && parsed.signCount <= input.storedCounter) {
    throw new WebAuthnError("counter_regression", "Passkey signature counter did not increase");
  }

  return { newCounter: parsed.signCount, userVerified: parsed.userVerified };
}
