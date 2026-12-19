import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { KeyError, openKey, parseSecret, sealKey } from "../odoo-key";
import { ValidationError, type Fields } from "./catalog";

/**
 * db:rotate-odoo-key: every firm's stored Odoo API key opened with the old ODOO_KEY_SECRET and sealed again under the new one,
 * bound to the same firm and address, in one transaction. A key that opens with neither secret stops the whole run before
 * anything is written. Keys that already open with the new secret are left as they are, so a second run is safe.
 */

export type Rotation = { resealed: string[]; alreadyNew: string[]; applied: boolean };

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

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
    const { rows } = await tx.execute<{ org_id: string; name: string; url: string; api_key: string }>(sql`select c.org_id, o.name, c.url, c.api_key
      from odoo_connections c join orgs o on o.id = c.org_id order by o.name, c.org_id ${apply ? sql`for update of c` : sql``}`);
    const open = (row: (typeof rows)[number], key: Buffer) => {
      try {
        return openKey(row.api_key, row.org_id, row.url, key);
      } catch (e) {
        if (e instanceof KeyError) return null;
        throw e;
      }
    };
    const resealed: { row: (typeof rows)[number]; plain: string }[] = [];
    const alreadyNew: string[] = [];
    const unreadable: string[] = [];
    for (const row of rows) {
      const plain = open(row, from!);
      if (plain !== null) resealed.push({ row, plain });
      else if (open(row, to!) !== null) alreadyNew.push(row.name);
      else unreadable.push(row.name);
    }
    if (unreadable.length) {
      throw new ValidationError({ keys: `The Odoo API ${plural(unreadable.length, "key", "keys")} of ${unreadable.join(", ")} ${plural(unreadable.length, "opens", "open")} with neither `
        + "ODOO_KEY_SECRET_OLD nor ODOO_KEY_SECRET. Nothing was changed. Check that ODOO_KEY_SECRET_OLD is the secret the dashboard uses now. If it is, the dashboard "
        + `can't read ${plural(unreadable.length, "that key", "those keys")} either: have the owner paste the API key again in Settings › Odoo, then run this again.` });
    }
    if (apply) {
      for (const { row, plain } of resealed) {
        await tx.execute(sql`update odoo_connections set api_key = ${sealKey(plain, row.org_id, row.url, to!)} where org_id = ${row.org_id}`);
        await tx.execute(sql`insert into audit_log (org_id, action, target, detail) values (${row.org_id}, 'org.odoo_key_rotated', ${`org:${row.org_id}`},
          'Odoo API key sealed again under a new ODOO_KEY_SECRET')`);
      }
    }
    return { resealed: resealed.map((r) => r.row.name), alreadyNew, applied: apply };
  }, apply ? undefined : { accessMode: "read only" });
}
