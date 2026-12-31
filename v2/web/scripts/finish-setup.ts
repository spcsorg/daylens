import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { markSetUp } from "../lib/data/setup";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:finish-setup -- --name "Exact firm name" [--apply] [--who]
Marks a firm as set up, so its owner isn't taken through setup. Without --apply it only says what's left.`;
let v;
try {
  v = parseArgs({ options: { name: { type: "string" }, apply: { type: "boolean" }, who: { type: "boolean" } } }).values;
} catch {
  v = {};
}
if (!v.name) {
  console.error(usage);
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the firm database's Postgres connection string.");
  process.exit(1);
}

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const left = await markSetUp(db, v.name, { apply: v.apply, who: v.who });
  if (!left.length) console.log(`${v.name} is already set up.`);
  else if (v.apply) console.log(`Marked ${v.name} as set up.`);
  else console.log(`${v.name} still has ${left.join(", ")} to do.\nDry run: nothing changed. Run again with --apply to mark it as set up.`);
} catch (e) {
  if (!(e instanceof ValidationError)) throw e;
  for (const message of Object.values(e.fields)) console.error(message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
