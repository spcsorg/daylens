import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Odoo API keys at rest: AES-256-GCM under ODOO_KEY_SECRET, a random nonce each time, bound to the org and the Odoo address it
 * was saved for, so pointing the row at another address in the database doesn't hand the key to that address.
 * Stored as "v1:" + base64url(nonce, ciphertext, tag). There is no plain-text fallback.
 */

export class KeyError extends Error {}

function secret() {
  const raw = process.env.ODOO_KEY_SECRET?.trim() ?? "";
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32 || key.toString("base64") !== raw) throw new KeyError("Set ODOO_KEY_SECRET on the server to 32 random bytes in standard base64 before using Odoo.");
  return key;
}

export function sealKey(plain: string, orgId: string, url: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret(), nonce, { authTagLength: 16 }).setAAD(Buffer.from(`${orgId} ${url}`));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return "v1:" + Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64url");
}

export function openKey(sealed: string, orgId: string, url: string) {
  const key = secret();
  const bytes = sealed.startsWith("v1:") ? Buffer.from(sealed.slice(3), "base64url") : Buffer.alloc(0);
  try {
    if (bytes.length < 28) throw new Error("too short");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(`${orgId} ${url}`)).setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString("utf8");
  } catch {
    throw new KeyError("Daylens can’t read the saved Odoo API key with this server’s ODOO_KEY_SECRET. An owner needs to paste the API key again in Settings.");
  }
}
