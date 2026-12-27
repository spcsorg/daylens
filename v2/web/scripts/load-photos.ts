import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { loadPhotos, type PhotoRow } from "../lib/data/photos";
import { connect } from "../lib/db/client";

const usage = `Usage: <a program that prints [{"email","photo"}]> | npm run -s db:load-photos -- --name "Exact firm name" [--apply]
Each photo is a JPEG in base64. They replace every photo the firm has. Without --apply it only counts them.`;
let v;
try {
  v = parseArgs({ options: { name: { type: "string" }, apply: { type: "boolean" } } }).values;
} catch {
  v = {};
}
if (!v.name || process.stdin.isTTY) {
  console.error(usage);
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the firm database's Postgres connection string.");
  process.exit(1);
}

let rows: PhotoRow[];
try {
  rows = JSON.parse(await text(process.stdin));
  if (!Array.isArray(rows) || !rows.length || rows.some((r) => typeof r?.email !== "string" || typeof r.photo !== "string")) throw new Error();
} catch {
  console.error("That isn’t a list of emails and photos, so nothing changed.");
  process.exit(1);
}

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const r = await loadPhotos(db, v.name, rows, { apply: v.apply });
  console.log(`${r.photos} of ${r.people} people have a photo. Left out: ${r.notPhotos} without a real photo, ${r.strangers} not in this firm.`);
  console.log(v.apply ? "Saved." : "Dry run: nothing changed. Run again with --apply to save them.");
} catch (e) {
  if (!(e instanceof ValidationError)) throw e;
  for (const message of Object.values(e.fields)) console.error(message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
