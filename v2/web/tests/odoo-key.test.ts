import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openKey, sealKey, KeyError } from "@/lib/odoo-key";

const secret = randomBytes(32).toString("base64");
const plain = "0123456789abcdef0123456789abcdef01234567";
const org = "6f1c2e0a-8a51-4bd4-9a39-0b8c7c1f5d10";
const url = "https://firm.example";

beforeEach(() => vi.stubEnv("ODOO_KEY_SECRET", secret));
afterEach(() => vi.unstubAllEnvs());

it("stores something other than the key, different every time, that opens back to it", () => {
  const sealed = sealKey(plain, org, url);
  expect(sealed).toMatch(/^v1:/);
  expect(sealed).not.toContain(plain);
  expect(Buffer.from(sealed.slice(3), "base64url").toString("latin1")).not.toContain(plain);
  expect(sealKey(plain, org, url)).not.toBe(sealed);
  expect(openKey(sealed, org, url)).toBe(plain);
});

it("refuses to open with another secret, for another org, or after tampering, without saying the key", () => {
  const sealed = sealKey(plain, org, url);
  const fails = (fn: () => unknown) => { try { fn(); return null; } catch (e) { return e as Error; } };
  vi.stubEnv("ODOO_KEY_SECRET", randomBytes(32).toString("base64"));
  const wrong = fails(() => openKey(sealed, org, url));
  expect(wrong).toBeInstanceOf(KeyError);
  expect(wrong!.message).toBe("Daylens can’t read the saved Odoo API key with this server’s ODOO_KEY_SECRET. An owner needs to paste the API key again in Settings.");
  vi.stubEnv("ODOO_KEY_SECRET", secret);
  expect(fails(() => openKey(sealed, "0b6f6c1e-0000-4000-8000-000000000000", url))).toBeInstanceOf(KeyError);
  expect(fails(() => openKey(sealed, org, "https://elsewhere.example"))).toBeInstanceOf(KeyError);
  expect(fails(() => openKey("v1:" + Buffer.from(sealed.slice(3), "base64url").subarray(0, 27).toString("base64url"), org, url))).toBeInstanceOf(KeyError);
  const bytes = Buffer.from(sealed.slice(3), "base64url");
  bytes[bytes.length - 1]! ^= 1;
  expect(fails(() => openKey("v1:" + bytes.toString("base64url"), org, url))).toBeInstanceOf(KeyError);
  expect(fails(() => openKey(plain, org, url))).toBeInstanceOf(KeyError);
  expect(JSON.stringify([wrong!.message, wrong!.stack])).not.toContain(plain);
});

it("never falls back to plain text when the secret is missing or not 32 bytes", () => {
  for (const value of ["", "short", randomBytes(16).toString("base64")]) {
    vi.stubEnv("ODOO_KEY_SECRET", value);
    expect(() => sealKey(plain, org, url)).toThrow("Set ODOO_KEY_SECRET on the server to 32 random bytes in standard base64 before using Odoo.");
    expect(() => openKey("v1:AAAA", org, url)).toThrow(KeyError);
  }
});
