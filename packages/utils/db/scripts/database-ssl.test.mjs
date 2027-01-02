import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveDatabaseConnection } from "../src/databaseSsl.mjs";

const NEON = "postgresql://user:pass@ep-example-pooler.eu-central-1.aws.neon.tech/quillhive";

describe("resolveDatabaseConnection", () => {
  it("verifies TLS for Neon with sslmode=require and strips sslmode from the URL", () => {
    const resolved = resolveDatabaseConnection(`${NEON}?sslmode=require&pgbouncer=true`, {});
    assert.deepEqual(resolved.ssl, { rejectUnauthorized: true });
    assert.ok(!resolved.connectionString.includes("sslmode"));
    assert.ok(resolved.connectionString.includes("pgbouncer=true"));
  });

  it("verifies TLS for a bare Neon URL with no sslmode (previously rejectUnauthorized:false)", () => {
    const resolved = resolveDatabaseConnection(NEON, {});
    assert.deepEqual(resolved.ssl, { rejectUnauthorized: true });
  });

  it("verifies TLS for verify-ca / verify-full / prefer / allow", () => {
    for (const mode of ["verify-ca", "verify-full", "prefer", "allow"]) {
      assert.deepEqual(
        resolveDatabaseConnection(`${NEON}?sslmode=${mode}`, {}).ssl,
        { rejectUnauthorized: true },
        mode,
      );
    }
  });

  it("never honours sslmode=no-verify or ssl=no-verify", () => {
    assert.deepEqual(resolveDatabaseConnection(`${NEON}?sslmode=no-verify`, {}).ssl, {
      rejectUnauthorized: true,
    });
    const viaParam = resolveDatabaseConnection(`${NEON}?ssl=no-verify`, {});
    assert.deepEqual(viaParam.ssl, { rejectUnauthorized: true });
    assert.ok(!viaParam.connectionString.includes("ssl="));
  });

  it("allows explicit sslmode=disable for local/private databases", () => {
    const resolved = resolveDatabaseConnection(
      "postgresql://user:pass@db.internal:5432/quillhive?sslmode=disable",
      {},
    );
    assert.equal(resolved.ssl, false);
    assert.ok(!resolved.connectionString.includes("sslmode"));
  });

  it("defaults local hosts to no TLS and remote hosts to verified TLS", () => {
    assert.equal(
      resolveDatabaseConnection("postgresql://user:pass@localhost:5432/quillhive", {}).ssl,
      false,
    );
    assert.equal(
      resolveDatabaseConnection("postgresql://user:pass@127.0.0.1:5432/quillhive", {}).ssl,
      false,
    );
    assert.deepEqual(
      resolveDatabaseConnection("postgresql://user:pass@db.example.com/quillhive", {}).ssl,
      { rejectUnauthorized: true },
    );
  });

  it("passes DATABASE_SSL_CA through for private-CA databases", () => {
    const resolved = resolveDatabaseConnection(NEON, {
      DATABASE_SSL_CA: "-----BEGIN CERTIFICATE-----\\nMIIB\\n-----END CERTIFICATE-----",
    });
    assert.equal(resolved.ssl.rejectUnauthorized, true);
    assert.ok(resolved.ssl.ca.includes("\nMIIB\n"));
  });

  it("fails closed on an unknown sslmode or a non-URL connection string", () => {
    assert.throws(
      () => resolveDatabaseConnection(`${NEON}?sslmode=whatever`, {}),
      /Unsupported DATABASE_URL sslmode/,
    );
    assert.throws(
      () => resolveDatabaseConnection("host=db.example.com dbname=quillhive", {}),
      /must be a postgres:\/\/ URL/,
    );
  });

  it("leaves an empty URL alone", () => {
    assert.deepEqual(resolveDatabaseConnection("", {}), {
      connectionString: "",
      ssl: undefined,
    });
  });
});
