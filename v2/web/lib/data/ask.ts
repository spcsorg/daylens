import { appDb, asAdmin, type Db } from "../db/client";
import { loadBlocks, loadOrg } from "../db/store";
import type { Tables } from "../domain/model";
import { addDays, atLocalTime, datesBetween, DAY_MS, dayStart, isoWeekday, localDate } from "../domain/time";
import { membersInScope, requireAdmin, requireMemberInScope, type Session } from "./access";
import { asWriter, audit } from "./catalog";
import { checkRange, projectLabel, type Range } from "./queries";

/**
 * What Ask reads beyond the screens' own calls: who and what the admin may name, and tracked work added up from blocks by
 * person, project, client, app, site or day, inside any part of the day. Every question leaves an `ask.asked` audit row.
 */

/** The admin's org, and the teams, people, clients and projects Ask may name for them. */
export function directory(t: Tables, session: Session | null) {
  const access = requireAdmin(t, session);
  const { org, member, teamIds } = access;
  const teamName = new Map(t.teams.filter((x) => x.orgId === org.id).map((x) => [x.id, x.name]));
  const teams = t.teams.filter((x) => x.orgId === org.id && (!teamIds || teamIds.includes(x.id)));
  return {
    org: { name: org.name, shortName: org.shortName, policy: org.policy },
    admin: { name: member.name, scope: teamIds ? teams.map((x) => x.name) : null },
    teams: teams.map((x) => ({ id: x.id, name: x.name })),
    people: membersInScope(t, access).map((m) => ({
      id: m.id,
      name: m.name,
      title: m.title,
      teams: t.teamMembers.filter((r) => r.memberId === m.id && teamName.has(r.teamId)).map((r) => teamName.get(r.teamId)!),
    })),
    clients: t.clients.filter((c) => c.orgId === org.id).map((c) => ({ id: c.id, name: c.name, code: c.code, billable: c.billable, archived: !!c.archivedAt })),
    projects: t.projects
      .filter((p) => p.orgId === org.id)
      .map((p) => ({ id: p.id, ...projectLabel(t, p.id), archived: !!p.archivedAt })),
  };
}

export type Directory = ReturnType<typeof directory>;

export type WorkBy = "person" | "project" | "client" | "app" | "site" | "day";
/** Evenings run from the end of core hours to midnight, on every day; outside core is all of a non-working day. */
export type WorkHours = "all" | "core" | "outside_core" | "evenings";
export type WorkArgs = Range & {
  by: WorkBy;
  teamId?: string;
  memberId?: string;
  clientId?: string;
  projectId?: string;
  app?: string;
  billable?: boolean;
  hours?: WorkHours;
};

const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));

/** Tracked work in the range for people in scope, clipped to each local day as rollups are, so totals match the dashboard. */
export function work(t: Tables, session: Session | null, args: WorkArgs) {
  checkRange(args);
  const access = requireAdmin(t, session);
  const { org } = access;
  const { timeZone: tz, coreStart, coreEnd, workingDays } = org.policy;
  const scope = membersInScope(t, access, args.teamId);
  const people = args.memberId ? [requireMemberInScope(t, access, args.memberId)].filter((m) => scope.includes(m)) : scope;
  const names = new Map(people.map((m) => [m.id, m.name]));
  const projects = new Map(t.projects.filter((p) => p.orgId === org.id).map((p) => [p.id, p]));
  const clients = new Map(t.clients.filter((c) => c.orgId === org.id).map((c) => [c.id, c]));
  const windows = new Map<string, [number, number][]>();
  const windowsOf = (date: string) => {
    const hit = windows.get(date);
    if (hit) return hit;
    const from = dayStart(date, tz);
    const to = dayStart(addDays(date, 1), tz);
    const working = workingDays.includes(isoWeekday(date));
    const coreFrom = atLocalTime(date, coreStart, tz);
    const coreTo = atLocalTime(date, coreEnd, tz);
    const out: [number, number][] = {
      all: [[from, to]],
      core: working ? [[coreFrom, coreTo]] : [],
      outside_core: working ? [[from, coreFrom], [coreTo, to]] : [[from, to]],
      evenings: [[coreTo, to]],
    }[args.hours ?? "all"] as [number, number][];
    windows.set(date, out);
    return out;
  };
  const app = args.app?.trim().toLowerCase();
  const rows = new Map<string, number>();
  const who = new Set<string>();
  let total = 0;
  let billable = 0;
  for (const b of t.blocks) {
    if (b.kind !== "work" || b.deleted || !names.has(b.memberId)) continue;
    const p = b.projectId ? projects.get(b.projectId) : undefined;
    if (args.projectId && p?.id !== args.projectId) continue;
    if (args.clientId && p?.clientId !== args.clientId) continue;
    if (args.billable !== undefined && (!p || p.billable !== args.billable)) continue;
    if (app && b.app?.toLowerCase() !== app) continue;
    const first = localDate(b.start, tz);
    const last = localDate(Math.max(b.start, b.end - 1), tz);
    for (const date of datesBetween(first > args.from ? first : args.from, last < args.to ? last : args.to)) {
      const seconds = windowsOf(date).reduce((a, [from, to]) => a + overlap(b.start, b.end, from, to), 0) / 1000;
      if (!seconds) continue;
      const key = { person: b.memberId, project: p?.id ?? "", client: p?.clientId ?? "", app: b.app ?? "", site: b.siteDomain ?? "", day: date }[args.by];
      rows.set(key, (rows.get(key) ?? 0) + seconds);
      who.add(b.memberId);
      total += seconds;
      if (p?.billable) billable += seconds;
    }
  }
  const label = (key: string): string => {
    if (args.by === "person") return names.get(key)!;
    if (args.by === "project") {
      if (!key) return "Needs a project";
      const l = projectLabel(t, key);
      return l.internal ? l.name : `${l.clientName} · ${l.name}`;
    }
    if (args.by === "client") return key ? (clients.get(key)?.name ?? "") : "Needs a project";
    if (args.by === "app") return key || "Unknown app";
    if (args.by === "site") return key || "Not on a website";
    return key;
  };
  return {
    totalSeconds: total,
    billableSeconds: billable,
    people: who.size,
    rows: [...rows]
      .map(([key, seconds]) => ({ key, label: label(key), seconds }))
      .sort((a, b) => (args.by === "day" ? a.key.localeCompare(b.key) : b.seconds - a.seconds || a.label.localeCompare(b.label))),
  };
}

export type Work = ReturnType<typeof work>;

export function getDirectory(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => directory(await loadOrg(tx, session.memberId), session));
}

export function getWork(session: Session, args: WorkArgs, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = requireAdmin(t, session);
    checkRange(args);
    const ids = args.memberId ? [requireMemberInScope(t, access, args.memberId).id] : membersInScope(t, access, args.teamId).map((m) => m.id);
    const tz = access.org.policy.timeZone;
    // A block that starts the evening before can run past midnight into the range.
    await loadBlocks(tx, t, access.org.id, dayStart(args.from, tz) - DAY_MS, dayStart(addDays(args.to, 1), tz), ids);
    return work(t, session, args);
  });
}

export type AskUsage = { model: string; inputTokens: number; outputTokens: number; costMicroUsd: number };

/** One audit row per question: who asked what, whether it was answered, and what it cost. Never the answer. */
export function recordAsk(session: Session, question: string, answered: boolean, usage: AskUsage, db: Db = appDb()) {
  return asWriter(session, db, (tx, _t, access) =>
    audit(tx, access, "ask.asked", "ask", JSON.stringify({ question, outcome: answered ? "answered" : "failed", ...usage })),
  );
}
