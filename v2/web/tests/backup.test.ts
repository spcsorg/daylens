import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getPeople } from "@/lib/data";
import { connect } from "@/lib/db/client";
import { backupDb, restoreDb } from "@/lib/db/ops";
import { freshDatabase, seededDatabase } from "./db";

const TABLES = ["orgs", "members", "teams", "team_members", "devices", "clients", "client_assignments", "projects", "assignments", "blocks", "daily_rollups", "timesheets", "timesheet_lines", "audit_log"];
const cleanup: (() => Promise<void>)[] = [];

afterAll(async () => {
  for (const c of cleanup.reverse()) await c();
});

async function counts(db: ReturnType<typeof connect>["db"]) {
  const out: Record<string, number> = {};
  for (const t of TABLES) out[t] = (await db.execute(sql.raw(`select count(*)::int as n from ${t}`))).rows[0]!.n as number;
  return out;
}

describe("backup and restore", () => {
  it("restores a pg_dump backup into a fresh database with the same rows and rollups", async () => {
    const source = await seededDatabase();
    cleanup.push(source.drop, () => source.pool.end());
    const dir = await mkdtemp(join(tmpdir(), "daylens-backup-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));

    const file = await backupDb(source.url, dir);
    expect(file).toMatch(/daylens-\d{4}-\d{2}-\d{2}T[\d-]+Z\.dump$/);
    // Windows has no owner-only mode bits; the folder's access list decides there.
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);

    const target = await freshDatabase();
    cleanup.push(target.drop);
    await restoreDb(target.url, file);
    const restored = connect(target.url);
    cleanup.push(() => restored.pool.end());

    const before = await counts(source.db);
    expect(before.blocks).toBeGreaterThan(10_000);
    expect(await counts(restored.db)).toEqual(before);

    const grace = source.tables.members.find((m) => m.name === "Grace Mukamana")!.id;
    const rollup = sql`select sum(seconds)::float as s, sum(billable_seconds)::float as b from daily_rollups where member_id = ${grace} and date = '2026-11-26'`;
    expect((await restored.db.execute(rollup)).rows[0]).toEqual((await source.db.execute(rollup)).rows[0]);

    const diane = { memberId: source.tables.members.find((m) => m.name === "Diane Ingabire")!.id };
    expect((await getPeople(diane, { from: "2026-11-16", to: "2026-11-22" }, restored.db)).length).toBe(26);
  });

  it("leaves a database that has moved on since the backup exactly as it was", async () => {
    const source = await seededDatabase();
    cleanup.push(source.drop, () => source.pool.end());
    const dir = await mkdtemp(join(tmpdir(), "daylens-backup-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const file = await backupDb(source.url, dir);
    await source.db.execute(sql`create table added_since (member_id uuid references members (id))`);
    await source.db.execute(sql`update orgs set short_name = 'Changed since'`);
    const before = await counts(source.db);
    await expect(restoreDb(source.url, file)).rejects.toThrow("added_since");
    expect(await counts(source.db)).toEqual(before);
    expect((await source.db.execute(sql`select short_name from orgs`)).rows).toEqual([{ short_name: "Changed since" }]);
  });

  it("keeps the database password off the pg_dump and pg_restore command lines, so the process list and a failure never show it", async () => {
    const target = await freshDatabase();
    cleanup.push(target.drop);
    const dir = await mkdtemp(join(tmpdir(), "daylens-backup-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const missing = new URL(target.url);
    missing.pathname += "_missing";
    const password = `:${missing.password}@`;
    const shown = (e: { message: string; cmd?: string; stderr?: string }) => [e.message, e.cmd, e.stderr].join("\n");

    // Every form libpq takes must still reach the server with the password, which is how it gets as far as the missing database.
    const twoHosts = missing.href.replace(missing.host, `${missing.host},${missing.host}`);
    const asParameter = `${missing.href.replace(password, "@")}?password=${missing.password}`;
    const twice = `${missing.href.replace(password, "@")}?password=wr0ng&sslmode=prefer&password=${missing.password}`;
    const encodedName = `${missing.href.replace(password, "@")}?%70assword=${missing.password}`;
    for (const address of [missing.href, twoHosts, asParameter, twice, encodedName]) {
      const dump = await backupDb(address, dir).catch(shown);
      expect(dump).toContain("pg_dump");
      expect(dump).toContain("does not exist");
      expect(dump).not.toContain(password);
      expect(dump).not.toContain(`assword=${missing.password}`);
    }
    // libpq reads a password up to the @ even with a ? in it, and a list of settings can't be searched safely, so it is refused unread.
    expect(await backupDb(missing.href.replace(password, ":wr?ng#pw@"), dir).catch(shown)).not.toContain("wr?ng#pw");
    const settings = await backupDb(`host=${missing.hostname} port=${missing.port} user=${missing.username} password=${missing.password} dbname=daylens`, dir).catch(shown);
    expect(settings).toContain("postgres://");
    expect(settings).not.toContain(`password=${missing.password}`);
    expect(await readdir(dir)).toEqual([]);
    const restore = await restoreDb(target.url, join(dir, "no-such.dump")).catch(shown);
    expect(restore).toContain("pg_restore");
    expect(restore).not.toContain(password);
  });
});
