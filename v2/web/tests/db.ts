import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { deserialize, serialize } from "node:v8";
import { Client, type Pool } from "pg";
import { inject } from "vitest";
import { connect } from "@/lib/db/client";
import { migrateDb } from "@/lib/db/ops";
import { replaceAll } from "@/lib/db/store";
import { seedTables } from "@/lib/data/seed";
import type { Tables } from "@/lib/domain/model";
import { seedFile } from "./seedFile";

export const NOW = Date.parse("2026-11-27T08:40:00Z");

function serverUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("The database tests need DATABASE_URL pointing at a Postgres server they can create databases on.");
  return url;
}

/** A new database on the test server, empty or a copy of another, and a way to drop it. */
export async function freshDatabase({ name = `daylens_test_${Math.random().toString(36).slice(2, 10)}`, copyOf }: { name?: string; copyOf?: string } = {}): Promise<{ url: string; drop: () => Promise<void> }> {
  const admin = new Client({ connectionString: serverUrl() });
  await admin.connect();
  try {
    await admin.query(`create database ${name}${copyOf ? ` template ${copyOf}` : ""}`);
  } finally {
    await admin.end();
  }
  const url = new URL(serverUrl());
  url.pathname = "/" + name;
  return {
    url: url.toString(),
    drop: async () => {
      const c = new Client({ connectionString: serverUrl() });
      await c.connect();
      try {
        await c.query(`drop database if exists ${name} with (force)`);
      } finally {
        await c.end();
      }
    },
  };
}

/** Fills the run's sample firm. Its rows appear under their own name only once everything worked, so a fill that failed is tried again whole. */
async function fill(name: string) {
  const { url, drop } = await freshDatabase({ name });
  try {
    await migrateDb(url);
    const tables = seedTables(NOW);
    const { db, pool } = connect(url);
    try {
      await replaceAll(db, tables);
    } finally {
      // A database can be copied only while nobody is connected to it.
      await pool.end();
    }
    const file = seedFile(name);
    await writeFile(file + ".part", serialize(tables));
    await rename(file + ".part", file);
  } catch (e) {
    await drop();
    throw e;
  }
}

/** The sample firm in a database of its own. It is filled once in a run, since that takes most of a test file's time, then copied. */
export async function seededDatabase() {
  const name = inject("seedDatabase");
  if (!existsSync(seedFile(name))) await fill(name);
  const tables = deserialize(await readFile(seedFile(name))) as Tables;
  const fresh = await freshDatabase({ copyOf: name });
  const { db, pool } = connect(fresh.url);
  return { ...fresh, db, pool, tables };
}

/** Makes someone an admin of the whole firm who may do everything an owner can give. */
export async function makeFirmAdmin(pool: Pool, memberId: string) {
  await pool.query("update members set role = 'admin', can_leave = true, can_approve = true, can_export = true, can_add = true where id = $1", [memberId]);
  await pool.query("insert into access_grants (org_id, member_id, level) select org_id, id, 'everything' from members where id = $1", [memberId]);
}
