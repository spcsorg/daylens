import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { rotateOdooKeys } from "../lib/data/odoo-rotate";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:rotate-odoo-key [-- --apply]
Set ODOO_KEY_SECRET_OLD to the secret the dashboard uses now and ODOO_KEY_SECRET to the new one, in the environment, never as arguments.
Without --apply it only checks that every firm's Odoo API key opens and counts what it would re-seal.`;
let apply: boolean | undefined;
try {
  apply = parseArgs({ options: { apply: { type: "boolean" } } }).values.apply;
} catch {
  console.error(usage);
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the firm database's Postgres connection string.");
  process.exit(1);
}

const keys = (n: number) => `${n} ${n === 1 ? "key" : "keys"}`;
const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const done = await rotateOdooKeys(db, { oldSecret: process.env.ODOO_KEY_SECRET_OLD, newSecret: process.env.ODOO_KEY_SECRET, apply });
  const label = (f: { id: string; name: string }) => `${f.name} (${f.id})`;
  for (const f of done.resealed) console.log(`${label(f)}: ${apply ? "re-sealed" : "would re-seal"}`);
  for (const f of done.alreadyNew) console.log(`${label(f)}: already sealed with the new secret`);
  if (!done.resealed.length && done.alreadyNew.length) {
    console.log("No key opened with ODOO_KEY_SECRET_OLD. If you haven't applied a rotation yet, check the two secrets aren't swapped.");
  }
  if (!apply) {
    console.log(`Dry run: nothing was changed. ${done.resealed.length ? `Run again with --apply to re-seal ${keys(done.resealed.length)}.` : "There is nothing to re-seal."}`);
  } else {
    console.log(`Re-sealed ${keys(done.resealed.length)}. Now set ODOO_KEY_SECRET on the dashboard to the new secret and restart it. Keep the old secret until Odoo works again.`);
  }
} catch (e) {
  // Never the error's own text: a failed query's message carries its parameters, and the database's can carry row values, both sealed keys.
  if (e instanceof ValidationError) for (const message of Object.values(e.fields)) console.error(message);
  else {
    const code = (e as { code?: unknown; cause?: { code?: unknown } }).cause?.code ?? (e as { code?: unknown }).code;
    console.error(`The rotation stopped on a database error${typeof code === "string" ? ` (code ${code})` : ""}. Run the dry run to confirm nothing changed.`);
  }
  process.exitCode = 1;
} finally {
  await pool.end();
}
