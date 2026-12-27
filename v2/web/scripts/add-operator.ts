import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { setOperator } from "../lib/data/firms";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:add-operator -- --email you@example.com [--remove] [--apply]
Lets that sign-in open the page over every firm, at /firms. Without --apply it only checks.`;
let v;
try {
  v = parseArgs({ options: { email: { type: "string" }, remove: { type: "boolean" }, apply: { type: "boolean" } } }).values;
} catch {
  console.error(usage);
  process.exit(1);
}
if (!v.email) {
  console.error(usage);
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the firm database's Postgres connection string.");
  process.exit(1);
}

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const { email, changed } = await setOperator(db, { email: v.email, remove: v.remove, apply: v.apply });
  if (!changed) console.log(v.remove ? `${email} isn’t an operator.` : `${email} is already an operator.`);
  else if (v.apply) console.log(v.remove ? `${email} can no longer open firms.` : `${email} can now open /firms.`);
  else console.log(`Dry run: would ${v.remove ? "remove" : "add"} ${email}. Run again with --apply.`);
} catch (e) {
  if (!(e instanceof ValidationError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
