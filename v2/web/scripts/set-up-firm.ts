import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { firmFaults, setUpFirm, type FirmFile } from "../lib/data/firm-file";
import { connect } from "../lib/db/client";
import { migrateDb } from "../lib/db/ops";

const usage = `Usage: npm run db:set-up-firm -- --file <private file outside the checkout>.json [--apply] [--who]
Sets up a whole firm: its owner, departments, clients, people and what Chat may cost. Without --apply it only checks.
Run it again to add what's missing. It prints no name or address, except who has no project yet when you add --who. The file's shape: README, Set up a firm.`;

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

let v: { file?: string; apply?: boolean; who?: boolean } = {};
try {
  v = parseArgs({ options: { file: { type: "string" }, apply: { type: "boolean" }, who: { type: "boolean" } } }).values;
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
  const inside = path.relative(checkout, real);
  if (!inside.startsWith("..") && !path.isAbsolute(inside)) stop("Keep the firm's file outside this checkout: the repository is public.");
  file = JSON.parse(readFileSync(real, "utf8")) as FirmFile;
} catch (e) {
  stop(e instanceof SyntaxError ? "The file isn't valid JSON." : "The file can't be read.");
}
const faults = firmFaults(file);
if (faults.length) stop(`Nothing changed. Fix these in the file:\n${faults.map((f) => "  " + f).join("\n")}`);

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  if (v.apply) await migrateDb(process.env.DATABASE_URL);
  const { applied, created, added, withoutProject } = await setUpFirm(file, db, { apply: v.apply });
  const items = [`${added.departments} departments`, `${added.clients} clients`, `${added.people} people`];
  if (added.projects) items.push(`${added.projects} projects for clients already there`);
  if (added.reportingLines !== undefined) items.push(`${added.reportingLines} reporting lines`, `${added.assignments} project assignments`);
  const counts = items.slice(0, -1).join(", ") + " and " + items.at(-1);
  console.log(applied ? `${created ? "Created the firm and its owner, and added" : "Added"} ${counts}.\nThe owner signs in with their work email. No email was sent.` : `Dry run: nothing changed. It would add ${counts}. Run again with --apply.`);
  if (withoutProject.length) {
    console.error(`Not ready: ${withoutProject.length === 1 ? "1 person has" : `${withoutProject.length} people have`} no project to put hours on${v.who ? `: ${withoutProject.join(", ")}` : ". Add --who to see who"}.`);
    process.exitCode = 1;
  } else console.log("Everyone has a project to put hours on.");
} catch (e) {
  // What went wrong can name someone, in its message or its query, so only the field or the database's code is said.
  const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
  if (e instanceof ValidationError) console.error(`Setup stopped at: ${Object.keys(e.fields).join(", ")}. What was added stays. Fix it and run this again.`);
  else if (code === "42703") console.error("Check the database version. Run npm run db:migrate before checking an older firm.");
  else if (code === "42P01") console.error("This database has no Daylens tables yet. Run npm run db:migrate first, or run this with --apply.");
  else console.error(`Setup stopped: the database or the sign-in service didn’t answer as expected${code ? ` (${code})` : ""}. What was added stays. Run this again.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
