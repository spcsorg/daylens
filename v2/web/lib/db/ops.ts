import { execFile } from "node:child_process";
import { mkdir, open, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { sealKey } from "../odoo-key";
import { connect, type Db } from "./client";

const run = promisify(execFile);

export async function migrateDb(url: string) {
  const { db, pool } = connect(url);
  try {
    await migrate(db, { migrationsFolder: resolve(import.meta.dirname, "../../drizzle") });
    await sealOdooKeys(db);
  } finally {
    await pool.end();
  }
}

/** Seals Odoo API keys saved before they were encrypted, then holds every row to the check. Without the secret it fails, leaving them for the next run. */
async function sealOdooKeys(db: Db) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ org_id: string; url: string; api_key: string }>(sql`select org_id, url, api_key from odoo_connections where api_key not like 'v1:%' for update`);
    if (rows.length && !process.env.ODOO_KEY_SECRET?.trim()) {
      throw new Error(`${rows.length} Odoo API key${rows.length === 1 ? " is" : "s are"} stored in plain text. Set ODOO_KEY_SECRET and run db:migrate again.`);
    }
    for (const row of rows) await tx.execute(sql`update odoo_connections set api_key = ${sealKey(row.api_key, row.org_id, row.url)} where org_id = ${row.org_id}`);
    await tx.execute(sql`alter table odoo_connections validate constraint odoo_connections_api_key_sealed`);
  });
}

/**
 * The address for pg_dump and pg_restore with its password moved to their environment: on the command line it shows in the
 * process list and in the error when either fails. Read the way libpq reads it: the user and password end at the first @
 * before any slash, the last password parameter wins, and a parameter's name may be percent-encoded.
 */
function target(url: string) {
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("DATABASE_URL must be an address that starts with postgres:// or postgresql://.");
  let password: string | undefined;
  const [address, ...rest] = url.replace(/^([a-z]+:\/\/[^:@/]*):([^@/]*)@/, (_, user: string, secret: string) => {
    password = secret;
    return `${user}@`;
  }).split("?");
  const parameters = rest.join("?").split("&").filter((parameter) => {
    const [name = "", ...value] = parameter.split("=");
    if (new URLSearchParams(name).keys().next().value !== "password") return !!parameter;
    password = value.join("=");
    return false;
  });
  const dbname = [address, parameters.join("&")].filter(Boolean).join("?");
  return { dbname, env: password === undefined ? process.env : { ...process.env, PGPASSWORD: decodeURIComponent(password) } };
}

/** pg_dump in custom format to a timestamped file in dir. Returns the file. */
export async function backupDb(url: string, dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = join(dir, `daylens-${new Date().toISOString().replace(/[:.]/g, "-")}.dump`);
  const { dbname, env } = target(url);
  // pg_dump keeps the mode of a file that exists, so it holds every firm's data readable by its owner alone.
  await (await open(file, "wx", 0o600)).close();
  await run("pg_dump", ["--format=custom", "--file", file, "--dbname", dbname], { env }).catch(async (e) => {
    await rm(file, { force: true });
    throw e;
  });
  return file;
}

/**
 * Restores a backup into the database at url, all of it or none. Creates the app role first, since roles live outside a dump.
 * It fails on a database that has had updates since the backup, because their tables hold on to the older ones: use an empty one.
 */
export async function restoreDb(url: string, file: string) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'daylens_app') THEN CREATE ROLE daylens_app NOLOGIN; END IF;
    END $$`);
    await client.query("GRANT daylens_app TO CURRENT_USER");
  } finally {
    await client.end();
  }
  const { dbname, env } = target(url);
  await run("pg_restore", ["--clean", "--if-exists", "--no-owner", "--exit-on-error", "--single-transaction", "--dbname", dbname, file], { env });
}
