import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { ValidationError } from "../lib/data/catalog";
import { loadOdooClients, odooRows, type OdooExport } from "../lib/data/odoo-clients";
import { connect } from "../lib/db/client";

const usage = `Usage: npm run db:load-odoo-clients -- --firm "Exact firm name" --clients <file>.json [--projects <file>.json] [--names <file>.json] [--apply]
Puts the firm's companies from Odoo where a director can search them, in place of the list before. Without --apply it only counts.
It changes no client and prints no name. Keep the files outside this checkout.`;

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}

let v: { firm?: string; clients?: string; projects?: string; names?: string; apply?: boolean } = {};
try {
  v = parseArgs({ options: { firm: { type: "string" }, clients: { type: "string" }, projects: { type: "string" }, names: { type: "string" }, apply: { type: "boolean" } } }).values;
} catch {
  // Usage says what to give.
}
if (!v.firm || !v.clients) stop(usage);
if (!process.env.DATABASE_URL) stop("Set DATABASE_URL to the firm database's Postgres connection string.");

const checkout = realpathSync(execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: import.meta.dirname, encoding: "utf8" }).trim());
function read(file: string) {
  try {
    const real = realpathSync(file);
    const inside = path.relative(checkout, real);
    if (!inside.startsWith("..") && !path.isAbsolute(inside)) stop("Keep the firm's files outside this checkout: the repository is public.");
    return JSON.parse(readFileSync(real, "utf8"));
  } catch {
    return stop("One of the files can't be read.");
  }
}

const { clients } = read(v.clients) as Pick<OdooExport, "clients">;
const work = v.projects ? (read(v.projects) as { projects: OdooExport["projects"]; clients: NonNullable<OdooExport["owners"]> }) : undefined;
const names = v.names ? (read(v.names) as { projects: (NonNullable<OdooExport["names"]>[number] & { source: string | null })[] }).projects : undefined;
const guessed = new Set(names?.filter((n) => n.source?.includes("another project")).map((n) => n.projectId));

const { db, pool } = connect(process.env.DATABASE_URL);
try {
  const rows = odooRows({ clients, projects: work?.projects, owners: work?.clients, names }, guessed);
  const { before, records, companies, withProject } = await loadOdooClients(db, v.firm, rows, { apply: v.apply });
  console.log(`${v.apply ? "Loaded" : "Dry run: nothing changed. It would load"} ${records} records of ${companies} companies, ${withProject} with an open project, in place of ${before}.`);
} catch (e) {
  const code = (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
  console.error(e instanceof ValidationError ? e.message : `The list wasn't loaded${code ? ` (${code})` : ""}. Nothing changed.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
