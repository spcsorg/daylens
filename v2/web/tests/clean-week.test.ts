import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { it, expect, vi } from "vitest";
import { daySnapshot } from "../../app/main/attributeWork";
import type { ReviewContext } from "../../app/main/cleanReview";
import type { WorkReview } from "../../app/shared/firm";
import { SyncQueue } from "../../app/main/syncQueue";
import type { Span } from "../../app/reader/queries";
import type { DayView } from "../../app/shared/types";
import type { SyncConfig } from "../../app/shared/desktopSync";
import { renderToStaticMarkup } from "react-dom/server";
import PersonPage from "@/app/(admin)/people/[id]/page";
import { answerQuestion } from "@/lib/domain/clean-ask";
import { getPerson } from "@/lib/data";
import { readAskFacts, askAboutHours } from "@/lib/data/clean-ask";
import { logReportAsk } from "@/lib/data/reports";
import { setAccess } from "@/lib/data/settings";
import { appDb } from "@/lib/db/client";
import { desktopSync } from "@/lib/desktop-sync";
import { activeSeconds, timeByApp } from "@/lib/domain/timeline";
import { addDays, dayStart } from "@/lib/domain/time";
import { NOW, seededDatabase } from "./db";

vi.mock("@/lib/db/client", async original => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

const viewer = vi.hoisted(() => ({ memberId: "", clients: [] as { id: string; code: string; billable: boolean }[] }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => viewer,
  openPage: async () => ({ org: { timeZone: "Africa/Kigali" }, clients: viewer.clients }),
  today: async () => "2026-11-27",
}));

const week = "2026-09-07";
const clients = ["Copper Brook", "Cedar Field", "Petal Wharf"];
const jobs = [
  [0, "Tax filing", ["VAT", "ledger"]], [0, "Annual accounts", ["invoices", "ledger"]],
  [1, "Audit engagement", ["audit", "budget review"]], [1, "Operations", ["staff planning", "delivery schedule"]],
  [2, "Storefront", ["wireframes", "page design", "pull request", "code review"]],
  [2, "Pay run", ["payroll"]],
] as const;

// Each card sets the truth before any matching. The client and project indexes refer to the catalogue above.
const cards = [
  ["VAT return", 0, 0, "VAT return"], ["annual accounts", 0, 1, "Annual accounts"],
  ["audit planning", 1, 2, "Audit planning"], ["budget review", 1, 2, "Budget review"],
  ["staff planning", 1, 3, "Staff planning"], ["delivery schedule", 1, 3, "Operations schedule"],
  ["wireframes", 2, 4, "Page design"], ["pull request", 2, 4, "Code review"],
  ["payroll", 2, 5, "Payroll"], ["invoices", 0, 1, "Invoices"],
  ["ledger", 0, null, "Ledger entries"], ["client work", 1, null, "Client work"],
  ["supplier payments", 0, 1, "Supplier payments"], ["code review", 2, 4, "Code review"],
] as const;
const staff = [
  { name: "Mira Vale", role: "Tax accountant", apps: ["outlook.exe", "excel.exe", "msedge.exe"], plan: [0, 1, 9, 10, 0] },
  { name: "Ivo Dell", role: "Audit lead", apps: ["com.microsoft.teams2", "com.microsoft.word", "com.microsoft.excel"], plan: [2, 3, 0, 2, 11] },
  { name: "Nia Finch", role: "Dispatcher", apps: ["firefox", "libreoffice-calc", "thunderbird"], plan: [4, 5, 8, 5, 4] },
  { name: "Sol Kite", role: "Product engineer", apps: ["code", "figma", "chromium"], plan: [7, 6, 13, 6, 7] },
  { name: "Uma Fern", role: "New payroll assistant", apps: ["winword.exe", "excel.exe", "outlook.exe"], plan: [8, 10, 12, 9, 11] },
];

const rhythms = [
  { apps: ["Outlook", "Excel", "Edge"], brief: 25, review: 600, pause: 60 },
  { apps: ["Teams", "Word", "Excel"], brief: 1620, review: 120, pause: 30 },
  { apps: ["Firefox", "LibreOffice Calc", "Thunderbird"], brief: 180, review: 900, pause: 110 },
  { apps: ["VS Code", "Figma", "Chromium"], brief: 2400, review: 360, pause: 15 },
  { apps: ["Word", "Excel", "Outlook"], brief: 90, review: 240, pause: 75 },
] as const;

function fixture(person: number, d: number, timeZone: string) {
  const { apps, plan } = staff[person]!;
  const date = addDays(week, d);
  const start = dayStart(date, timeZone);
  const spans: Span[] = [];
  const day: DayView = { date, today: addDays(week, 8), total_ms: 0, first_day: null,
    hours: Array.from({ length: 24 }, (_, hour) => ({
      start_ms: start + hour * 3600000, end_ms: start + (hour + 1) * 3600000,
      gap: null, from_history: false, current: false, edited: false, recorded_until_ms: null,
      title: null, summary: null, facts: { apps: [], titles: [] },
    })) };
  const truth = [];
  const hidden: Span[] = [];
  let cursor = start + (person === 2 ? 6 : 8 + person % 2) * 3600000;
  function visit(seconds: number, title: string, app: string, extra: Partial<Span> = {}) {
    const s = cursor;
    cursor += seconds * 1000;
    const span = { s, e: cursor, app_id: app, app_name: app, title, url: null, site: null, ...extra };
    spans.push(span);
    return span;
  }
  const count = d < 5 ? 5 : d === 5 && [2, 3].includes(person) ? 2 : d === 6 && person === 1 ? 1 : 0;
  for (let i = 0; i < count; i++) {
    const [work, c, p, title] = cards[plan[(i + d) % plan.length]!]!;
    const missingClient = d === 3 && i === 2;
    const text = missingClient ? work : clients[c] + " — " + work;
    const seconds = (58 + (13 * i + 7 * d + 3 * person) % 37) * 60;
    const s = cursor;
    // Long calls for the lead, quick handoffs for the dispatcher, longer coding sessions for the engineer.
    const { brief, review, pause } = rhythms[person]!;
    const notes = 35;
    visit(brief, text + " — brief", apps[0]!);
    visit(notes, text + " — notes", apps[2]!);
    if (i === 1) cursor += pause * 1000;
    visit(seconds - brief - notes - review, text + " — draft 41", apps[1]!);
    visit(review, text + " — review", apps[0]!);
    truth.push({ s, e: cursor, c, p, title, seconds, missingClient });
    if (i === 0) hidden.push(visit(60, text + " — film trailer", apps[2]!));
    if (i === 1) hidden.push(visit(600, text, apps[2]!, { site: "twigbank.example" }));
    if (i === 2) {
      hidden.push(visit(480, text, apps[0]!, { url: "https://desk.example/doctor/results" }));
      cursor += 40 * 60000;
      visit(8, "New tab", apps[2]!);
    }
    if (i === 3) hidden.push(visit(120, text + " — private", apps[1]!));
    if (i === 4) visit(13, "New tab", apps[2]!);
  }
  if (!count) hidden.push(visit(1800, "Copper Brook VAT return — Netflix", apps[0]!));
  return { day, spans, hidden, truth };
}

it.each([false, true])("reconciles the same week through the outbox, People and Intelligence with review %s", async (reviewed) => {
  const env = await seededDatabase();
  const { db, pool, tables } = env;
  vi.mocked(appDb).mockReturnValue(db);
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  try {
    const orgId = tables.orgs[0]!.id;
    const owner = { memberId: tables.members[35]!.id };
    const team = randomUUID();
    const ids = staff.map(() => randomUUID());
    const clientIds = clients.map(() => randomUUID());
    const projects = jobs.map(() => randomUUID());
    await pool.query("insert into teams(id,org_id,name) values ($1,$2,'Harbour')", [team, orgId]);
    for (const [i, name] of clients.entries()) {
      await pool.query("insert into clients(id,org_id,name,code,aliases,domains,billable) values($1,$2,$3,$4,'{}','{}',true)",
        [clientIds[i], orgId, name, "FIX-" + i]);
    }
    for (const [i, [c, name, keywords]] of jobs.entries()) {
      await pool.query("insert into projects(id,org_id,client_id,name,code,keywords,billable) values($1,$2,$3,$4,$5,$6,true)",
        [projects[i], orgId, clientIds[c], name, "JOB-" + i, keywords]);
    }
    const lead = { memberId: ids[1]! };
    viewer.memberId = owner.memberId;
    viewer.clients = clientIds.map((id, i) => ({ id, code: "FIX-" + i, billable: true }));
    const screens = [];
    const story = [];
    const scores = [];
    for (const [person, memberId] of ids.entries()) {
      const { name, role } = staff[person]!;
      await pool.query("insert into members(id,org_id,email,name,title,role,status) values($1,$2,$3,$4,$5,'employee','active')",
        [memberId, orgId, person + "@invented.invalid", name, role]);
      if (person < 2) await pool.query("insert into team_members(org_id,team_id,member_id,is_admin_scope) values($1,$2,$3,false)", [orgId, team, memberId]);
      for (const project of projects) await pool.query("insert into assignments(org_id,member_id,project_id) values($1,$2,$3)", [orgId, memberId, project]);
      const scope = { orgId, memberId };
      const config = await desktopSync(scope, undefined, true) as SyncConfig;
      expect(config.cleanHours).toBe(true);
      expect(config.projects).toHaveLength(jobs.length);
      const queue = new SyncQueue(":memory:");
      const lessons: ReviewContext["lessons"] = [];
      const references: ReviewContext["references"] = new Map();
      const score = { name, knownProjects: 0, windows: 0, private: 0, expected: 0, recognized: 0, assigned: 0, open: 0, seconds: 0, kept: 0 };
      try {
        queue.setConfig(config);
        for (let d = 0; d < 7; d++) {
          const { day, spans, truth, hidden } = fixture(person, d, config.timeZone);
          const choices: WorkReview[] = [];
          const run = (callbacks: Pick<ReviewContext, "show" | "verified">) =>
            daySnapshot(day, config, [], spans, undefined, spans, [], {
              deviceId: queue.deviceId, decisions: queue.decisions(), lessons, references, ...callbacks,
            }).filter(b => b.clientId);
          const automatic = run({ show: r => choices.push(r) });
          expect(choices.filter(x => !x.clientId)).toHaveLength(d === 3 ? 1 : 0);
          if (d === 3) expect(choices.find(r => !r.clientId)?.earlierDays).toBe(3);
          expect(choices.every(r => hidden.every(h => r.endMs <= h.s || r.startMs >= h.e))).toBe(true);
          expect(automatic.every(b => truth.every(t => !t.missingClient || b.endMs <= t.s || b.startMs >= t.e))).toBe(true);
          const confirmed = [];
          if (reviewed) for (const row of choices) {
            // Scripted replies are separate from the work cards and never given to the unaided pass.
            const projectId = !row.clientId && row.earlierDays >= 2 && row.options.length === 1
              ? row.options[0] : person === 4 && d < 2 && row.task === "Supplier payments" ? projects[1] : undefined;
            if (!projectId) continue;
            expect(row.options).toContain(projectId);
            const { key, startMs, endMs } = row;
            queue.decide({ key, startMs, endMs, projectId, at: dayStart(addDays(day.date, 1), config.timeZone) - 1000 });
            confirmed.push(startMs);
          }
          const blocks = reviewed ? run({ verified: lesson => lessons.push(lesson) }) : automatic;
          expect(new Set(blocks.filter(b => b.attribution === "corrected").map(b => b.groupStartMs))).toEqual(new Set(confirmed));
          score.windows += spans.length;
          score.private += hidden.length;
          score.expected += truth.length;
          score.knownProjects += truth.filter(t => t.p !== null).length;
          for (const item of truth) score.seconds += item.seconds;
          queue.replaceDay(day.date, blocks);
          const batch = queue.pending();
          expect(JSON.stringify(batch)).not.toMatch(/brief|draft 41|notes|film|doctor|private|twigbank|Netflix|\.example|—|url|site|app_id|pattern|reviewKey|options/i);
          expect(batch.every(b => hidden.every(h => b.endMs <= h.s || b.startMs >= h.e))).toBe(true);
          const payload = { blocks: batch, deviceId: queue.deviceId, platform: "linux", appVersion: "fixture" };
          await desktopSync(scope, payload);
          await desktopSync(scope, payload);
          queue.ack(batch);
          const view = await getPerson(owner, { memberId, from: day.date, to: day.date });
          const entries = view.entries.filter(e => e.kind === "work");
          expect(entries.map(e => e.start)).toEqual(truth.filter(x => reviewed || !x.missingClient).map(x => x.s));
          const clean = entries.map(e => {
            const expected = truth.find(x => x.s === e.start)!;
            const seconds = activeSeconds(e);
            expect([e.end, e.label, e.clientId, e.projectId ?? null, seconds]).toEqual([
              expected.e, expected.title, clientIds[expected.c], expected.p === null || (!reviewed && expected.title === "Supplier payments") ? null : projects[expected.p], expected.seconds]);
            const { apps, brief, review } = rhythms[person]!;
            const appTime = timeByApp(e);
            expect(Object.fromEntries(appTime)).toEqual({
              [apps[0]]: brief + review, [apps[1]]: seconds - brief - review - 35, [apps[2]]: 35,
            });
            expect(e.summary).toBeTruthy();
            if (expected.title === "Client work") expect(e.summary).toBe("The task is unclear.");
            score.recognized++;
            score.kept += seconds;
            if (e.projectId) score.assigned++;
            else score.open++;
            return { s: e.start, e: e.end, seconds, title: e.label, summary: e.summary, client: clients[expected.c],
              project: expected.p === null || !e.projectId ? null : jobs[expected.p][1],
              apps: appTime };
          });
          expect(view.totals.seconds).toBe(clean.reduce((n, e) => n + e.seconds, 0));
          story.push({ date: day.date, name, role, spans, clean, confirmed });
          if ((person === 0 && d === 0) || (person === 2 && d === 3) || (person === 4 && d === 0)) {
            const page = await PersonPage({ params: Promise.resolve({ id: memberId }), searchParams: Promise.resolve({ date: day.date }) });
            const html = renderToStaticMarkup(page);
            expect(html).not.toMatch(/App activity|0\.00 h|draft 41|twigbank|doctor|film trailer|clean:/);
            expect(html).toContain("35s");
            expect(html).not.toContain("left:-");
            if (person === 2) expect(html).toContain("12 AM");
            expect(html.match(/class="hour-title"/g)).toHaveLength(clean.length);
            screens.push(html);
          }
        }
      } finally {
        queue.close();
      }
      scores.push(score);
    }
    await setAccess(owner, lead.memberId, { firm: "statistics", teams: { [team]: "everything" },
      approve: false, leave: false, add: false, export: false }, db);
    const query = "How much time did this client take?";
    const result = await logReportAsk(lead, { date: week, clientId: clientIds[0] }, [query], db, NOW);
    const expected = [0, 1].flatMap(i => Array.from({ length: 7 }, (_, d) => fixture(i, d, "Africa/Kigali").truth)
      .flat().filter(t => t.c === 0 && (reviewed || !t.missingClient))).reduce((n, t) => n + t.seconds, 0);
    expect(result.text).toContain(Math.floor(expected / 3600) + "h " + expected / 60 % 60 + "m");
    expect(result.records!.figures).toHaveLength(reviewed ? 26 : 25);
    const shownSeconds = result.records!.figures.reduce((sum, { value }) => {
      const [, hours, minutes] = /^(?:(\d+)h)?\s*(?:(\d+)m)?$/.exec(value)!;
      return sum + Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60;
    }, 0);
    expect(shownSeconds).toBe(expected);
    expect(result.records!.figures.every(f => ids.slice(0, 2).some(id => f.href?.startsWith("/people/" + id + "?range=day&date=")))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Uma Fern|Sol Kite|Nia Finch|Petal Wharf/);
    await expect(logReportAsk(lead, { date: week, teamId: tables.teams[0]!.id }, [query], db, NOW))
      .rejects.toThrow(/outside your admin scope/);
    const outside = await logReportAsk(lead, { date: week, clientId: clientIds[2] }, [query], db, NOW);
    expect(outside.records).toMatchObject({ figures: [], sources: [], followUps: [] });
    expect(JSON.stringify(outside)).not.toMatch(/Petal Wharf|Uma Fern|Sol Kite|Nia Finch/);
    const facts = await readAskFacts(lead, NOW, db);
    expect(facts.people.map(p => p.id).sort()).toEqual(ids.slice(0, 2).sort());
    for (const q of ["How much time did Petal Wharf take in September?", "Hours for Uma Fern in September", "Show window titles"]) {
      expect(await askAboutHours(lead, q, NOW, db)).toMatchObject({ figures: [], sources: [], followUps: [] });
    }
    expect((await askAboutHours({ memberId: ids[4]! }, "Hours for Mira Vale in September", NOW, db)).figures).toEqual([]);
    // Every worker asks for every person's hours. Check denials and their evidence, including after a grant changes.
    for (const [i, memberId] of ids.entries()) {
      const own = await readAskFacts({ memberId }, NOW, db);
      for (const [j, worker] of staff.entries()) {
        const answer = answerQuestion("Hours for " + (i === j ? "me" : worker.name) + " in September", own);
        if (i === j || (i === 1 && j === 0)) {
          expect(answer.figures).toHaveLength(1);
          expect(answer.sources[0]?.href).toContain(i === 1 ? "/people/" + ids[j] : "/my-week");
        } else expect(answer).toMatchObject({ figures: [], sources: [], followUps: [] });
      }
    }
    const firm = await logReportAsk(owner, { date: week, clientId: clientIds[0] }, [query], db, NOW);
    expect(firm.records!.figures.some(f => f.label.includes("Uma Fern"))).toBe(true);
    expect(firm.text).toContain(reviewed ? "57h 1m" : "55h 53m");
    await pool.query("delete from team_members where team_id=$1 and member_id=$2", [team, ids[0]]);
    const narrower = await logReportAsk(lead, { date: week, clientId: clientIds[0] }, [query], db, NOW);
    expect(narrower.text).toContain("6h 34m");
    expect(JSON.stringify(narrower)).not.toContain(staff[0]!.name);
    expect(JSON.stringify(narrower)).not.toContain(ids[0]!);
    await pool.query("update clients set private=true where id=$1", [clientIds[0]]);
    const restricted = await desktopSync({ orgId, memberId: lead.memberId }, undefined, true) as SyncConfig;
    expect(restricted.clients.some(c => c.id === clientIds[0])).toBe(false);
    expect(restricted.projects.some(p => p.clientId === clientIds[0])).toBe(false);
    expect(await askAboutHours(owner, "How much time did Copper Brook take in September?", NOW, db))
      .toMatchObject({ figures: [], sources: [], followUps: [] });
    expect(story.flatMap(d => d.confirmed)).toHaveLength(reviewed ? 7 : 0);
    expect(scores.reduce((n, s) => n + s.open, 0)).toBe(reviewed ? 20 : 25);
    expect(scores.reduce((n, s) => n + s.kept, 0)).toBe(reviewed ? 592080 : 569880);
    const suffix = reviewed ? ".reviewed" : "";
    if (process.env.CLEAN_SCREENS) writeFileSync(process.env.CLEAN_SCREENS + suffix, JSON.stringify(screens));
    if (process.env.CLEAN_WEEK) writeFileSync(process.env.CLEAN_WEEK + suffix, JSON.stringify({ scores, story, query,
      answer: result.text, firm: firm.text, figures: result.records!.figures.map(({ label, value }) => ({ label, value })) }));
  } finally {
    vi.restoreAllMocks();
    await pool.end();
    await env.drop();
  }
});
