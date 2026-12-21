import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { migrateDb } from "@/lib/db/ops";
import { ORG } from "@/lib/domain/firm";
import { freshDatabase } from "./db";

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let db: Client;
const seed = () => promisify(execFile)("npx", ["tsx", "scripts/seed.ts"], { env: { ...process.env, DATABASE_URL: fresh.url } })
  .then(({ stdout }) => ({ code: 0, stdout, stderr: "" }), (e) => ({ code: e.code as number, stdout: e.stdout as string, stderr: e.stderr as string }));
const firms = async () => (await db.query("select name from orgs order by name")).rows.map((r) => r.name);

beforeAll(async () => {
  fresh = await freshDatabase();
  await migrateDb(fresh.url);
  db = new Client({ connectionString: fresh.url });
  await db.connect();
});
afterAll(async () => {
  await db.end();
  await fresh.drop();
});

it("seeds an empty database, and again over the sample firm alone", async () => {
  expect((await seed()).stdout).toMatch(/^Seeded 40 people/);
  expect((await seed()).code).toBe(0);
  expect(await firms()).toEqual([ORG.name]);
});

it("refuses a database that holds any other firm, and deletes nothing", async () => {
  await db.query(`insert into orgs (name, short_name, domains, policy, retention)
    select 'Larchmont Partners', 'Larchmont', '{larchmont.example}', policy, retention from orgs`);
  const run = await seed();
  expect(run.code).not.toBe(0);
  expect(run.stderr).toContain("This database holds Larchmont Partners, which isn’t the sample firm");
  expect(await firms()).toEqual([ORG.name, "Larchmont Partners"]);
  expect((await db.query("select count(*)::int as n from members")).rows[0].n).toBe(40);
});
