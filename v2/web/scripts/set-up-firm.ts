import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { firmFaults, setUpFirm, type FirmFile } from "../lib/data/firm-file";
import { connect } from "../lib/db/client";
import { migrateDb } from "../lib/db/ops";

const usage = `Usage: npm run db:set-up-firm -- --file <private file outside the checkout>.json [--apply]
Sets up a whole firm: its owner, departments, clients, people and what Chat may cost. Without --apply it only checks.
Run it again to add what's missing. It never prints a name or an address. The file's shape: README, Set up a firm.`;

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

let v: { file?: string; apply?: boolean } = {};
try {
  v = parseArgs({ options: { file: { type: "string" }, apply: { type: "boolean" } } }).values;
} catch {
  // Usage says what to give.
}
if (!v.file) stop(usage);
if (!process.env.DATABASE_URL) stop("Set DATABASE_URL to the firm database's Postgres connection string.");

let file: FirmFile;
try {
  const real = realpathSync(v.file);
  // The repository is public, and a firm's names in it would be one commit away from being too.
  const checkout = realpathSync(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: import.meta.dirname, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  if (!path.relative(checkout, real).startsWith("..")) stop("Keep the firm's file outside this checkout: the repository is public.");
  file = JSON.parse(readFileSync(real, "utf8")) as FirmFile;
} catch (e) {
  stop(e instanceof SyntaxError ? "The file isn't valid JSON." : "The file can't be read.");
}
const faults = firmFaults(file);
if (faults.length) stop(`Nothing changed. Fix these in the file:\n${faults.map((f) => "  " + f).join("\n")}`);

if (v.apply) await migrateDb(process.env.DATABASE_URL);
const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const { applied, created, added } = await setUpFirm(file, db, { apply: v.apply });
  const counts = `${added.departments} departments, ${added.clients} clients and ${added.people} people`;
  console.log(applied ? `${created ? "Created the firm and its owner, and added" : "Added"} ${counts}.\nThe owner signs in with their work email. No email was sent.` : `Dry run: nothing changed. It would add ${counts}. Run again with --apply.`);
} catch (e) {
  if (!(e instanceof ValidationError)) throw e;
  // What went wrong can name someone, so only the field is said.
  console.error(`Setup stopped at: ${Object.keys(e.fields).join(", ")}. What was added stays. Fix it and run this again.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
