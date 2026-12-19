import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { KeyError, openKey, parseSecret, sealKey } from "../odoo-key";
import { ValidationError, type Fields } from "./catalog";

/**
 * db:rotate-odoo-key: every firm's stored Odoo API key opened with the old ODOO_KEY_SECRET and sealed again under the new one,
 * bound to the same firm and address, in one transaction. A key that opens with neither secret stops the whole run before
 * anything is written. Keys that already open with the new secret are left as they are, so a second run is safe.
 */

export type Firm = { id: string; name: string };
export type Rotation = { resealed: Firm[]; alreadyNew: Firm[]; applied: boolean };

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const labels = (firms: Firm[]) => firms.map((f) => `${f.name} (${f.id})`).join(", ");

export async function rotateOdooKeys(db: Db, { oldSecret, newSecret, apply = false }: { oldSecret: string | undefined; newSecret: string | undefined; apply?: boolean }): Promise<Rotation> {
  const from = parseSecret(oldSecret);
  const to = parseSecret(newSecret);
  const errors: Fields = {};
  if (!from) errors.ODOO_KEY_SECRET_OLD = "Set ODOO_KEY_SECRET_OLD to the secret the dashboard uses now, 32 random bytes in standard base64.";
  if (!to) errors.ODOO_KEY_SECRET = "Set ODOO_KEY_SECRET to the new secret, 32 random bytes in standard base64 (openssl rand -base64 32).";
  if (from && to && from.equals(to)) errors.ODOO_KEY_SECRET = "ODOO_KEY_SECRET_OLD and ODOO_KEY_SECRET are the same secret. Set ODOO_KEY_SECRET to the new one.";
  if (Object.keys(errors).length) throw new ValidationError(errors);

  return db.transaction(async (tx) => {
    // With apply, the rows are locked as they're read, so a save in progress finishes first and its key is the one re-sealed.
    if (apply) await tx.execute(sql`set local lock_timeout = '10s'`);
    const { rows } = await tx.execute<{ id: string; name: string; url: string; api_key: string }>(sql`select c.org_id as id, o.name, c.url, c.api_key
      from odoo_connections c join orgs o on o.id = c.org_id order by o.name, c.org_id ${apply ? sql`for update of c` : sql``}`).catch((e) => {
      if ((e as { cause?: { code?: string } }).cause?.code !== "55P03") throw e;
      throw new ValidationError({ keys: "Another change to a firm's Odoo connection held it for 10 seconds. Nothing was changed; run this again." });
    });
    const open = (row: (typeof rows)[number], key: Buffer) => {
      try {
        return openKey(row.api_key, row.id, row.url, key);
      } catch (e) {
        if (e instanceof KeyError) return null;
        throw e;
      }
    };
    const resealed: { row: (typeof rows)[number]; plain: string }[] = [];
    const alreadyNew: Firm[] = [];
    const unreadable: Firm[] = [];
    const plainText: Firm[] = [];
    for (const row of rows) {
      const plain = row.api_key.startsWith("v1:") ? open(row, from!) : null;
      if (plain !== null) resealed.push({ row, plain });
      else if (!row.api_key.startsWith("v1:")) plainText.push(row);
      else if (open(row, to!) !== null) alreadyNew.push(row);
      else unreadable.push(row);
    }
    const errors: string[] = [];
    if (plainText.length) {
      errors.push(`The Odoo API ${plural(plainText.length, "key", "keys")} of ${labels(plainText)} ${plural(plainText.length, "is", "are")} stored in plain text. Run db:migrate `
        + "with the dashboard's current ODOO_KEY_SECRET first, which seals it, then run this again.");
    }
    if (unreadable.length) {
      errors.push(`The Odoo API ${plural(unreadable.length, "key", "keys")} of ${labels(unreadable)} ${plural(unreadable.length, "opens", "open")} with neither `
        + "ODOO_KEY_SECRET_OLD nor ODOO_KEY_SECRET. Check that ODOO_KEY_SECRET_OLD is the secret the dashboard uses now. If it is, the dashboard "
        + `can't read ${plural(unreadable.length, "that key", "those keys")} either: have the owner paste the API key again in Settings › Odoo, then run this again.`);
    }
    if (errors.length) throw new ValidationError({ keys: `${errors.join(" ")} Nothing was changed.` });
    if (apply) {
      for (const { row, plain } of resealed) {
        await tx.execute(sql`update odoo_connections set api_key = ${sealKey(plain, row.id, row.url, to!)} where org_id = ${row.id}`);
        await tx.execute(sql`insert into audit_log (org_id, action, target, detail) values (${row.id}, 'org.odoo_key_rotated', ${`org:${row.id}`},
          'Odoo API key sealed again under a new ODOO_KEY_SECRET')`);
      }
    }
    const firm = ({ id, name }: Firm) => ({ id, name });
    return { resealed: resealed.map((r) => firm(r.row)), alreadyNew: alreadyNew.map(firm), applied: apply };
  }, apply ? undefined : { accessMode: "read only" });
}
