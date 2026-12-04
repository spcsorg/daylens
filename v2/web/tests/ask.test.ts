import { readFileSync } from "node:fs";
import path from "node:path";
import { desc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { answerAsk } from "@/lib/ask/ask";
import { AskFailure, ASK_EFFORT, ASK_MODEL, type AskModel } from "@/lib/ask/claude";
import { names } from "@/lib/ask/shared";
import { runTool, type Ctx } from "@/lib/ask/tools";
import { AccessError } from "@/lib/data/access";
import { directory, work } from "@/lib/data/ask";
import { people } from "@/lib/data/queries";
import { seedTables } from "@/lib/data/seed";
import { auditLog } from "@/lib/db/schema";
import { NOW, seededDatabase } from "./db";

const t = seedTables(NOW);
const byName = (name: string) => t.members.find((m) => m.name === name)!;
const diane = { memberId: byName("Diane Ingabire").id };
const owner = { memberId: byName("Paul Mwangi").id };
const week = { from: "2026-11-16", to: "2026-11-22" };
const grace = byName("Grace Mukamana");

describe("the work tool, in the admin's scope", () => {
  it("adds blocks up to the same totals as the people table", () => {
    const w = work(t, owner, { ...week, by: "person" });
    const sum = people(t, owner, week, NOW).reduce((a, r) => a + r.seconds, 0);
    expect(w.rows.reduce((a, r) => a + r.seconds, 0)).toBeCloseTo(sum, 3);
    expect(w.totalSeconds).toBeCloseTo(sum, 3);
    expect(w.rows.length).toBe(40);
  });

  it("shows a team-scoped admin only their own teams", () => {
    const inScope = new Set(people(t, diane, week, NOW).map((r) => r.memberId));
    expect(inScope.size).toBe(26);
    const w = work(t, diane, { ...week, by: "person" });
    expect(w.rows.every((r) => inScope.has(r.key))).toBe(true);
    expect(() => work(t, diane, { ...week, by: "person", memberId: byName("Tomás Herrera").id })).toThrow(AccessError);
    expect(() => work(t, diane, { ...week, by: "person", teamId: t.teams.find((x) => x.name === "Advisory")!.id })).toThrow(AccessError);
  });

  it("splits the day into core, outside core and evenings without losing time", () => {
    const all = work(t, owner, { ...week, by: "person", memberId: grace.id });
    const core = work(t, owner, { ...week, by: "person", memberId: grace.id, hours: "core" });
    const outside = work(t, owner, { ...week, by: "person", memberId: grace.id, hours: "outside_core" });
    const evenings = work(t, owner, { ...week, by: "person", memberId: grace.id, hours: "evenings" });
    expect(core.totalSeconds + outside.totalSeconds).toBeCloseTo(all.totalSeconds, 3);
    expect(evenings.totalSeconds).toBeGreaterThan(0);
    expect(evenings.totalSeconds).toBeLessThanOrEqual(outside.totalSeconds);
  });

  it("filters by app, client and project, case-insensitively", () => {
    const apps = work(t, owner, { ...week, by: "app" });
    expect(apps.rows.map((r) => r.label)).toContain("Outlook");
    const loud = work(t, owner, { ...week, by: "person", app: "Outlook" });
    const quiet = work(t, owner, { ...week, by: "person", app: "outlook" });
    expect(loud.totalSeconds).toBeCloseTo(quiet.totalSeconds, 6);
    expect(loud.totalSeconds).toBeGreaterThan(0);
    const lakeside = t.clients.find((c) => c.name === "Lakeside Breweries")!;
    const byClient = work(t, owner, { ...week, by: "person", clientId: lakeside.id });
    const audit = t.projects.find((p) => p.name === "FY2026 statutory audit")!;
    const byProject = work(t, owner, { ...week, by: "person", projectId: audit.id });
    expect(byProject.totalSeconds).toBeLessThanOrEqual(byClient.totalSeconds);
    expect(byClient.rows.every((r) => r.seconds > 0)).toBe(true);
  });

  it("refuses ranges that aren't dates", () => {
    expect(() => work(t, owner, { from: "last week", to: week.to, by: "person" })).toThrow(AccessError);
    expect(() => work(t, owner, { from: "2026-09-01", to: "2026-12-31", by: "person" })).toThrow("two months or less");
  });
});

describe("the directory the model may name", () => {
  it("holds only what the admin can see, with stable short ids", () => {
    const dir = directory(t, diane);
    expect(dir.people.length).toBe(26);
    expect(dir.teams.map((x) => x.name).sort()).toEqual(["Audit", "Tax"]);
    expect(dir.admin.scope).toEqual(["Audit", "Tax"]);
    const n = names(dir);
    expect([...n.byAlias.keys()].every((k) => /^[ptcj]\d+$/.test(k))).toBe(true);
    expect(n.byAlias.get(n.alias.get(grace.id)!)?.name).toBe("Grace Mukamana");
    expect(names(directory(t, diane)).alias.get(grace.id)).toBe(n.alias.get(grace.id));
  });
});

describe("with the seeded firm in Postgres", () => {
  let seeded: Awaited<ReturnType<typeof seededDatabase>>;
  let dbOwner: { memberId: string };
  let dbDiane: { memberId: string };
  const db = () => seeded.db;
  const name = (n: string) => seeded.tables.members.find((m) => m.name === n)!;
  const ctxFor = (session: { memberId: string }): Ctx => {
    const dir = directory(seeded.tables, session);
    return { session, db: db(), dir, names: names(dir), now: NOW, results: [] };
  };

  it("runs tools as the signed-in admin and hands errors back to the model", async () => {
    seeded = await seededDatabase();
    dbOwner = { memberId: name("Paul Mwangi").id };
    dbDiane = { memberId: name("Diane Ingabire").id };
    const ctx = ctxFor(dbOwner);
    const first = await runTool(ctx, "work", { from: week.from, to: week.to, group_by: "person" });
    expect(first.isError).toBe(false);
    expect(ctx.results[0]?.ref).toBe("r1");
    expect(ctx.results[0]?.view.href).toMatch(/^\/people/);
    expect(JSON.parse(first.content).rows.length).toBe(40);

    const bad = await runTool(ctx, "work", { from: week.from, to: week.to, group_by: "person", person: "p999" });
    expect(bad.isError).toBe(true);
    expect(ctx.results.length).toBe(1);

    const scoped = ctxFor(dbDiane);
    const tomas = names(directory(seeded.tables, dbOwner)).alias.get(name("Tomás Herrera").id)!;
    const outside = await runTool(scoped, "work", { from: week.from, to: week.to, group_by: "person", person: tomas });
    expect(outside.isError).toBe(true);
    expect(outside.content).toContain("no person");

    const sheets = await runTool(ctxFor(dbOwner), "timesheets", { week: week.from });
    expect(sheets.isError).toBe(false);
    const out = JSON.parse(sheets.content);
    expect(out.counts["waiting for approval"]).toBeGreaterThan(0);
    expect(out.people.every((p: { id?: string }) => p.id === undefined || p.id.startsWith("p"))).toBe(true);
  }, 120_000);

  const scripted = (turns: { calls?: { id: string; name: string; input: unknown }[]; text?: string }[], tokens = { input: 100, output: 50 }): AskModel => ({
    async turn(_req, onText) {
      const next = turns.shift();
      if (!next) throw new Error("the script ran out of turns");
      if (next.text !== undefined) {
        for (let i = 0; i < next.text.length; i += 17) onText(next.text.slice(0, i + 17));
        return { text: next.text, calls: [], content: [], inputTokens: tokens.input, outputTokens: tokens.output };
      }
      return { text: "", calls: next.calls!, content: [], inputTokens: tokens.input, outputTokens: tokens.output };
    },
  });

  it("answers through a tool call, links only known names, and audits the question", async () => {
    const model = scripted([
      { calls: [{ id: "c1", name: "work", input: { from: week.from, to: week.to, group_by: "person", hours: "evenings" } }] },
      {
        text: JSON.stringify({
          text: "[Olivier Habimana](p14) worked the most evening time this week, 7.2 hours, mostly on the [Hillcrest grant audit](j3). Nobody else passed 5 hours.",
          card: "r1",
          sources: ["r1"],
        }),
      },
    ]);
    const streamed: string[] = [];
    const out = await answerAsk({ session: dbOwner, question: "Who worked the most evenings this week?", model, db: db(), onText: (t) => streamed.push(t) });
    expect(out.kind).toBe("answer");
    if (out.kind !== "answer") return;
    expect(out.answer.text).toContain("[[p14]]Olivier Habimana[[/]]");
    expect(out.answer.links.p14).toMatch(/^\/people\//);
    const top = work(seeded.tables, dbOwner, { ...week, by: "person", hours: "evenings" }).rows[0]!;
    expect(out.answer.card?.rows[0]?.label).toBe(top.label);
    expect(out.answer.card?.rows[0]?.href).toMatch(/^\/people\//);
    expect(out.answer.sources.length).toBe(1);
    expect(streamed.at(-1)).toBe("Olivier Habimana worked the most evening time this week, 7.2 hours, mostly on the Hillcrest grant audit. Nobody else passed 5 hours.");

    const rows = await db().select().from(auditLog).where(eq(auditLog.action, "ask.asked")).orderBy(desc(auditLog.at));
    const last = JSON.parse(rows[0]!.detail!);
    expect(rows[0]!.actorId).toBe(dbOwner.memberId);
    expect(last.question).toBe("Who worked the most evenings this week?");
    expect(last.outcome).toBe("answered");
    expect(last.model).toBe("claude-opus-5-5");
    expect(last.costMicroUsd).toBe(100 * 4 * 2 + 50 * 20 * 2);
  }, 120_000);

  it("drops sources and links the record can't back, and audits failures too", async () => {
    const hallucinated = scripted([
      {
        text: JSON.stringify({ text: "Someone spent 12 hours on [Acme Corp](c99).", card: "r9", sources: ["r9"] }),
      },
    ]);
    const out = await answerAsk({ session: dbOwner, question: "Anything on Acme?", model: hallucinated, db: db() });
    expect(out.kind).toBe("answer");
    if (out.kind !== "answer") return;
    expect(out.answer.text).toBe("Someone spent 12 hours on Acme Corp.");
    expect(out.answer.card).toBeNull();
    expect(out.answer.sources).toEqual([]);

    const failing: AskModel = {
      async turn() {
        throw new AskFailure("Couldn’t reach Claude. Try again.");
      },
    };
    const failed = await answerAsk({ session: dbOwner, question: "Will it rain?", model: failing, db: db() });
    expect(failed).toEqual({ kind: "failed", message: "Couldn’t reach Claude. Try again." });
    const rows = await db().select({ detail: auditLog.detail }).from(auditLog).where(eq(auditLog.action, "ask.asked")).orderBy(desc(auditLog.at));
    expect(JSON.parse(rows[0]!.detail!).outcome).toBe("failed");
  }, 120_000);

  afterAll(async () => {
    await seeded.pool.end();
    await seeded.drop();
  });
});

describe("the model and effort", () => {
  it("match the desktop app's Ask", () => {
    const desktop = readFileSync(path.resolve(import.meta.dirname, "../../retrieval/anthropicApi.ts"), "utf8");
    expect(desktop).toContain(`ASK_MODEL = '${ASK_MODEL}'`);
    expect(desktop).toContain(`ASK_EFFORT = '${ASK_EFFORT}'`);
  });
});
