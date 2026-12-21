import { createHash, createSign, generateKeyPairSync, sign as cryptoSign, type KeyObject } from "crypto";
import { describe, expect, it } from "vitest";
import {
  verifyAuthentication,
  verifyRegistration,
  WebAuthnError,
} from "../features/auth/webauthn";

// ─── Minimal CBOR encoder for building attestation objects ──────────────────
function cborHead(major: number, value: number): Buffer {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value < 256) return Buffer.from([(major << 5) | 24, value]);
  if (value < 65536) {
    const buf = Buffer.alloc(3);
    buf[0] = (major << 5) | 25;
    buf.writeUInt16BE(value, 1);
    return buf;
  }
  const buf = Buffer.alloc(5);
  buf[0] = (major << 5) | 26;
  buf.writeUInt32BE(value, 1);
  return buf;
}
function cbor(value: unknown): Buffer {
  if (typeof value === "number") {
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (Buffer.isBuffer(value)) {
    return Buffer.concat([cborHead(2, value.length), value]);
  }
  if (Array.isArray(value)) {
    return Buffer.concat([cborHead(4, value.length), ...value.map(cbor)]);
  }
  if (value instanceof Map) {
    const parts = [cborHead(5, value.size)];
    for (const [k, v] of value) parts.push(cbor(k), cbor(v));
    return Buffer.concat(parts);
  }
  throw new Error(`Cannot CBOR-encode ${typeof value}`);
}

const RP_ID = "quillhive.pages.dev";
const ORIGIN = "https://quillhive.pages.dev";
const CHALLENGE = "test-challenge-value-1234567890";

function clientData(type: string, challenge = CHALLENGE, origin = ORIGIN): Buffer {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }), "utf8");
}

function authData(options: {
  flags: number;
  signCount?: number;
  credentialId?: Buffer;
  coseKey?: Buffer;
  rpId?: string;
}): Buffer {
  const rpIdHash = createHash("sha256").update(options.rpId ?? RP_ID).digest();
  const counter = Buffer.alloc(4);
  counter.writeUInt32BE(options.signCount ?? 0);
  const parts: Buffer[] = [rpIdHash, Buffer.from([options.flags]), counter];
  if (options.credentialId && options.coseKey) {
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(options.credentialId.length);
    parts.push(Buffer.alloc(16), credLen, options.credentialId, options.coseKey);
  }
  return Buffer.concat(parts);
}

interface TestCredential {
  credentialId: Buffer;
  coseKey: Buffer;
  privateKey: KeyObject;
  alg: number;
}

function makeEs256Credential(): TestCredential {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const coseKey = cbor(new Map<unknown, unknown>([
    [1, 2], [3, -7], [-1, 1],
    [-2, Buffer.from(jwk.x, "base64url")],
    [-3, Buffer.from(jwk.y, "base64url")],
  ]));
  return { credentialId: Buffer.from("credential-es256-0001"), coseKey, privateKey, alg: -7 };
}

function makeEd25519Credential(): TestCredential {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" }) as { x: string };
  const coseKey = cbor(new Map<unknown, unknown>([
    [1, 1], [3, -8], [-1, 6],
    [-2, Buffer.from(jwk.x, "base64url")],
  ]));
  return { credentialId: Buffer.from("credential-ed25519-01"), coseKey, privateKey, alg: -8 };
}

function makeRs256Credential(): TestCredential {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as { n: string; e: string };
  const coseKey = cbor(new Map<unknown, unknown>([
    [1, 3], [3, -257],
    [-1, Buffer.from(jwk.n, "base64url")],
    [-2, Buffer.from(jwk.e, "base64url")],
  ]));
  return { credentialId: Buffer.from("credential-rs256-0001"), coseKey, privateKey, alg: -257 };
}

function signAssertion(cred: TestCredential, data: Buffer): Buffer {
  if (cred.alg === -8) return cryptoSign(null, data, cred.privateKey);
  const signer = createSign("sha256");
  signer.update(data);
  signer.end();
  return signer.sign(cred.privateKey);
}

function register(cred: TestCredential, overrides: Partial<Parameters<typeof verifyRegistration>[0]> = {}) {
  const attestationObject = cbor(new Map<unknown, unknown>([
    ["fmt", "none"],
    ["attStmt", new Map()],
    ["authData", authData({
      flags: 0x01 | 0x04 | 0x40, // UP + UV + AT
      signCount: 0,
      credentialId: cred.credentialId,
      coseKey: cred.coseKey,
    })],
  ]));
  return verifyRegistration({
    attestationObject,
    clientDataJSON: clientData("webauthn.create"),
    challenge: CHALLENGE,
    rpId: RP_ID,
    allowedOrigins: [ORIGIN],
    ...overrides,
  });
}

function authenticate(
  cred: TestCredential,
  storedPublicKey: string,
  overrides: {
    signCount?: number;
    storedCounter?: number;
    flags?: number;
    challenge?: string;
    origin?: string;
    rpId?: string;
    signature?: Buffer;
    requireUserVerification?: boolean;
  } = {},
) {
  const authenticatorData = authData({
    flags: overrides.flags ?? (0x01 | 0x04),
    signCount: overrides.signCount ?? 1,
    rpId: overrides.rpId,
  });
  const clientDataJSON = clientData("webauthn.get", overrides.challenge ?? CHALLENGE, overrides.origin ?? ORIGIN);
  const signed = Buffer.concat([
    authenticatorData,
    createHash("sha256").update(clientDataJSON).digest(),
  ]);
  return verifyAuthentication({
    authenticatorData,
    clientDataJSON,
    signature: overrides.signature ?? signAssertion(cred, signed),
    storedPublicKey,
    storedCounter: overrides.storedCounter ?? 0,
    challenge: CHALLENGE,
    rpId: RP_ID,
    allowedOrigins: [ORIGIN],
    requireUserVerification: overrides.requireUserVerification,
  });
}

describe("WebAuthn registration verification", () => {
  it.each([
    ["ES256", makeEs256Credential],
    ["Ed25519", makeEd25519Credential],
    ["RS256", makeRs256Credential],
  ])("registers a %s credential with fmt=none and authenticates with it", (_name, make) => {
    const cred = make();
    const result = register(cred);
    expect(result.credentialId).toBe(cred.credentialId.toString("base64url"));
    expect(result.storedPublicKey.startsWith("cose-v1:")).toBe(true);
    const auth = authenticate(cred, result.storedPublicKey, { signCount: 5 });
    expect(auth.newCounter).toBe(5);
    expect(auth.userVerified).toBe(true);
  });

  it("accepts packed self-attestation with a valid signature", () => {
    const cred = makeEs256Credential();
    const data = authData({
      flags: 0x01 | 0x40,
      credentialId: cred.credentialId,
      coseKey: cred.coseKey,
    });
    const cd = clientData("webauthn.create");
    const sig = signAssertion(cred, Buffer.concat([data, createHash("sha256").update(cd).digest()]));
    const attestationObject = cbor(new Map<unknown, unknown>([
      ["fmt", "packed"],
      ["attStmt", new Map<unknown, unknown>([["alg", -7], ["sig", sig]])],
      ["authData", data],
    ]));
    const result = verifyRegistration({
      attestationObject,
      clientDataJSON: cd,
      challenge: CHALLENGE,
      rpId: RP_ID,
      allowedOrigins: [ORIGIN],
    });
    expect(result.credentialId).toBe(cred.credentialId.toString("base64url"));
  });

  it("rejects unsupported attestation formats instead of accepting them unverified", () => {
    const cred = makeEs256Credential();
    const attestationObject = cbor(new Map<unknown, unknown>([
      ["fmt", "tpm"],
      ["attStmt", new Map()],
      ["authData", authData({ flags: 0x41, credentialId: cred.credentialId, coseKey: cred.coseKey })],
    ]));
    expect(() => verifyRegistration({
      attestationObject,
      clientDataJSON: clientData("webauthn.create"),
      challenge: CHALLENGE,
      rpId: RP_ID,
      allowedOrigins: [ORIGIN],
    })).toThrowError(expect.objectContaining({ code: "unsupported_attestation_format" }));
  });

  it("rejects wrong challenge, origin, and RP ID at registration", () => {
    const cred = makeEs256Credential();
    expect(() => register(cred, { clientDataJSON: clientData("webauthn.create", "other-challenge") }))
      .toThrowError(expect.objectContaining({ code: "challenge_mismatch" }));
    expect(() => register(cred, { clientDataJSON: clientData("webauthn.create", CHALLENGE, "https://evil.example") }))
      .toThrowError(expect.objectContaining({ code: "origin_mismatch" }));
    expect(() => register(cred, { rpId: "evil.example" }))
      .toThrowError(expect.objectContaining({ code: "rp_id_mismatch" }));
  });
});

describe("WebAuthn authentication verification", () => {
  it("rejects a forged signature (the old credentialId-only impersonation)", () => {
    const cred = makeEs256Credential();
    const attacker = makeEs256Credential();
    const { storedPublicKey } = register(cred);
    // Attacker knows the credentialId and signs with their own key.
    const authenticatorData = authData({ flags: 0x05, signCount: 1 });
    const cd = clientData("webauthn.get");
    const forged = signAssertion(attacker, Buffer.concat([
      authenticatorData,
      createHash("sha256").update(cd).digest(),
    ]));
    expect(() => authenticate(cred, storedPublicKey, { signature: forged }))
      .toThrowError(expect.objectContaining({ code: "invalid_signature" }));
    expect(() => authenticate(cred, storedPublicKey, { signature: Buffer.alloc(64, 7) }))
      .toThrowError(WebAuthnError);
  });

  it("rejects replayed challenge, wrong origin, missing user presence", () => {
    const cred = makeEs256Credential();
    const { storedPublicKey } = register(cred);
    expect(() => authenticate(cred, storedPublicKey, { challenge: "stale-challenge" }))
      .toThrowError(expect.objectContaining({ code: "challenge_mismatch" }));
    expect(() => authenticate(cred, storedPublicKey, { origin: "https://evil.example" }))
      .toThrowError(expect.objectContaining({ code: "origin_mismatch" }));
    expect(() => authenticate(cred, storedPublicKey, { flags: 0x04 }))
      .toThrowError(expect.objectContaining({ code: "user_not_present" }));
    expect(() => authenticate(cred, storedPublicKey, { flags: 0x01, requireUserVerification: true }))
      .toThrowError(expect.objectContaining({ code: "user_not_verified" }));
  });

  it("enforces the signature counter clone check but accepts synced passkeys (0)", () => {
    const cred = makeEs256Credential();
    const { storedPublicKey } = register(cred);
    expect(authenticate(cred, storedPublicKey, { signCount: 10, storedCounter: 9 }).newCounter).toBe(10);
    expect(() => authenticate(cred, storedPublicKey, { signCount: 10, storedCounter: 10 }))
      .toThrowError(expect.objectContaining({ code: "counter_regression" }));
    expect(authenticate(cred, storedPublicKey, { signCount: 0, storedCounter: 10 }).newCounter).toBe(0);
  });

  it("refuses legacy unverified stored keys", () => {
    const cred = makeEs256Credential();
    expect(() => authenticate(cred, Buffer.from("legacy-spki").toString("base64url")))
      .toThrowError(expect.objectContaining({ code: "passkey_reregister_required" }));
  });
});
