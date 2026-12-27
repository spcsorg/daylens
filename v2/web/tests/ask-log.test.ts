import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAudit } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { replayAsk } from "@/lib/data/askReports";
import { auditView } from "@/lib/data/audit";
import { getReportPage, logReportAsk } from "@/lib/data/reports";
import { asAdmin } from "@/lib/db/client";
import { localDate } from "@/lib/domain/time";
import { period } from "@/lib/period";
import { makeFirmAdmin, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const NOW = Date.parse("2026-11-27T08:40:00Z");
// Rows are logged at the real time, so the audit log is read for this month in the firm's time zone.
const month = period("month", undefined, localDate(Date.now(), "Africa/Kigali"));
const MONTH = { from: month.from, to: month.to };
const WEEK = { date: "2026-11-23" };

beforeAll(async () => {
  env = await seededDatabase();
  // A second, firm-wide admin, to check that admins don't read each other's questions.
  await makeFirmAdmin(env.pool, id("Joyce Nyiramana"));
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

const asked = async () =>
  (await env.pool.query("select actor_id, action, target, detail from audit_log where action = 'report.asked' order by at, id")).rows as { actor_id: string; action: string; target: string; detail: string }[];

describe("logging each admin's Reports questions (FR-29)", () => {
  it("records the question and the answer Daylens worked out on the server, as the admin who asked", async () => {
    await logReportAsk(as("Diane Ingabire"), WEEK, ["Which client had the most hours?"], env.db, NOW);
    const page = await getReportPage(as("Diane Ingabire"), WEEK, env.db, NOW);
    if (typeof page === "string") throw new Error(page);
    const answer = replayAsk(page.data, ["Which client had the most hours?"]).at(-1)!.answer.text;
    expect(answer).toMatch(/\S/);
    expect(await asked()).toEqual([
      { actor_id: id("Diane Ingabire"), action: "report.asked", target: `ask:${id("Diane Ingabire")}`, detail: `“Which client had the most hours?”: ${answer}` },
    ]);
  });

  it("answers a follow-up from the questions before it, the way the screen does", async () => {
    const questions = ["Which client had the most hours?", "Compare that with last week"];
    await logReportAsk(as("Paul Mwangi"), WEEK, questions, env.db, NOW);
    const page = await getReportPage(as("Paul Mwangi"), WEEK, env.db, NOW);
    if (typeof page === "string") throw new Error(page);
    const answer = replayAsk(page.data, questions).at(-1)!.answer.text;
    expect(answer).toMatch(/last week/);
    expect((await asked()).at(-1)).toMatchObject({ actor_id: id("Paul Mwangi"), detail: `“Compare that with last week”: ${answer}` });
  });

  it("refuses employees, empty questions and oversized ones", async () => {
    await expect(logReportAsk(as("Grace Mukamana"), WEEK, ["Who worked most?"], env.db, NOW)).rejects.toThrow(AccessError);
    await expect(logReportAsk(as("Diane Ingabire"), WEEK, ["  "], env.db, NOW)).rejects.toThrow(AccessError);
    await expect(logReportAsk(as("Diane Ingabire"), WEEK, ["x".repeat(501)], env.db, NOW)).rejects.toThrow(AccessError);
    await expect(logReportAsk(as("Diane Ingabire"), WEEK, Array(201).fill("Top people"), env.db, NOW)).rejects.toThrow(AccessError);
    expect(await asked()).toHaveLength(2);
  });

  it("logs at most 200 questions per admin a day", async () => {
    const org = env.tables.orgs[0]!.id;
    await env.pool.query("insert into audit_log (org_id, actor_id, action, target, detail) select $1, $2::uuid, 'report.asked', 'ask:' || $2::text, 'An earlier question' from generate_series(1, 200)", [org, id("Joyce Nyiramana")]);
    await expect(logReportAsk(as("Joyce Nyiramana"), WEEK, ["Top people"], env.db, NOW)).rejects.toThrow("200 questions");
    await env.pool.query("delete from audit_log where actor_id = $1", [id("Joyce Nyiramana")]);
  });

  it("quotes the question so a question can't pass for an answer", async () => {
    await logReportAsk(as("Paul Mwangi"), WEEK, ["Top people”: Nobody recorded time"], env.db, NOW);
    expect((await asked()).at(-1)!.detail).toMatch(/^“Top people": Nobody recorded time”: /);
    await env.pool.query("delete from audit_log where id = (select id from audit_log where action = 'report.asked' order by at desc limit 1)");
  });

  it("shows owners every admin's questions in the audit log, and other admins only their own", async () => {
    const owner = await getAudit(as("Paul Mwangi"), MONTH, undefined, env.db);
    expect(owner.rows.filter((r) => r.what === "Asked Daylens").map((r) => r.who).sort()).toEqual(["Diane Ingabire", "Paul Mwangi"]);
    expect(owner.rows.find((r) => r.who === "Diane Ingabire" && r.what === "Asked Daylens")!.target).toBe("Reports");
    const diane = await getAudit(as("Diane Ingabire"), MONTH, undefined, env.db);
    expect(diane.rows.filter((r) => r.what === "Asked Daylens").map((r) => r.who)).toEqual(["Diane Ingabire"]);
    const joyce = await getAudit(as("Joyce Nyiramana"), MONTH, undefined, env.db);
    expect(joyce.rows.filter((r) => r.what === "Asked Daylens")).toEqual([]);
  });

  it("checks the same in the database, whatever the query asks for", async () => {
    const seen = (name: string) =>
      asAdmin(env.db, id(name), async (tx) => (await tx.execute(sql`select actor_id from audit_log where action = 'report.asked'`)).rows.map((r) => r.actor_id as string).sort());
    expect(await seen("Paul Mwangi")).toEqual([id("Diane Ingabire"), id("Paul Mwangi")].sort());
    expect(await seen("Diane Ingabire")).toEqual([id("Diane Ingabire")]);
    expect(await seen("Joyce Nyiramana")).toEqual([]);
  });

  it("hides another admin's question in the module too", () => {
    const record = { id: "00000000-0000-4000-8000-000000000001", actorId: id("Diane Ingabire"), action: "report.asked", target: `ask:${id("Diane Ingabire")}`, detail: "“Top people”: …", at: NOW };
    const t = structuredClone(env.tables);
    const joyce = t.members.find((m) => m.id === id("Joyce Nyiramana"))!;
    Object.assign(joyce, { role: "admin" });
    t.accessGrants.push({ orgId: joyce.orgId, memberId: joyce.id, teamId: null, level: "everything" });
    expect(auditView(t, as("Joyce Nyiramana"), MONTH, [record], []).rows).toEqual([]);
    expect(auditView(t, as("Paul Mwangi"), MONTH, [record], []).rows).toHaveLength(1);
  });
});
