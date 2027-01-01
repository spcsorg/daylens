import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { assignments, members } from "../db/schema";
import { loadAssignments } from "../db/store";
import { projectsCalled } from "../domain/lists";
import { asWriter, audit, ValidationError } from "./catalog";
import type { FirmFile } from "./firm-file";
import { requireOwner } from "./settings";

const key = (s: unknown) => typeof s === "string" ? s.trim().toLowerCase() : "";
const pair = (a: string, b: string) => JSON.stringify([key(a), key(b)]);
type Report = { person: string; manager: string; at: string };
type Placement = { clientName: string; title: string; person: string; at: string };

function circular(edges: Map<string, string>, start: string) {
  const seen = new Set<string>();
  for (let id: string | undefined = start; id; id = edges.get(id)) {
    if (seen.has(id)) return true;
    seen.add(id);
  }
  return false;
}

/** References are only to rows in this file. Never use the file to look up a stranger by email. */
export function firmLinks(f: Partial<FirmFile>, faults: string[]) {
  const reports: Report[] = [];
  const placements: Placement[] = [];
  const people = [f.owner, ...(Array.isArray(f.people) ? f.people : [])];
  const emails = new Set(people.map((p) => key(p?.email)));
  const edges = new Map<string, string>();
  people.forEach((p, i) => {
    if (p?.reportsTo == null) return;
    const at = (i ? `people[${i - 1}]` : "owner") + ".reportsTo";
    const person = key(p.email), manager = key(p.reportsTo);
    if (!manager || !emails.has(manager)) faults.push(at + ": unknown manager");
    else {
      edges.set(person, manager);
      if (circular(edges, person)) faults.push(at + ": circular reporting line");
      reports.push({ person, manager, at });
    }
  });

  const projects = new Set<string>();
  if (Array.isArray(f.clients)) f.clients.forEach((c, i) => {
    if (Array.isArray(c?.projects)) c.projects.forEach((name, j) => {
      const project = pair(c.name, name);
      if (projects.has(project)) faults.push(`clients[${i}].projects[${j}]: duplicate project`);
      projects.add(project);
    });
  });
  const seen = new Set<string>();
  if (f.projectAssignments !== undefined && !Array.isArray(f.projectAssignments)) faults.push("projectAssignments: needs a list");
  else f.projectAssignments?.forEach((row, i) => {
    const at = `projectAssignments[${i}]`;
    const project = pair(row?.client, row?.project);
    if (!projects.has(project)) faults.push(at + ": unknown client or project");
    if (!Array.isArray(row?.assignedPeople) || !row.assignedPeople.length) faults.push(at + ".assignedPeople: needs a list of work emails");
    else row.assignedPeople.forEach((email, j) => {
      const person = key(email), path = at + `.assignedPeople[${j}]`;
      const id = JSON.stringify([project, person]);
      if (!person || !emails.has(person)) faults.push(path + ": unknown person");
      else if (seen.has(id)) faults.push(path + ": duplicate assignment");
      else placements.push({ clientName: key(row.client), title: key(row.project), person, at: path });
      seen.add(id);
    });
  });
  return { reports, placements };
}

type Links = ReturnType<typeof firmLinks>;

export function linkCounts({ reports, placements }: Links) {
  return reports.length || placements.length ? { reportingLines: reports.length, assignments: placements.length } : {};
}

/** Validate against the current directory under the same lock as project edits. All links commit together. */
export function connectFirm(db: Db, memberId: string, links: Links, apply: boolean) {
  return asWriter({ memberId }, db, async (tx, t, access) => {
    requireOwner(access);
    const orgId = access.org.id;
    const people = new Map(t.members.map((m) => [key(m.email), m]));
    const edges = new Map(t.members.flatMap((m) => m.managerId ? [[m.id, m.managerId] as const] : []));
    const counts = { reportingLines: 0, assignments: 0 };
    for (const { person, manager, at } of links.reports) {
      const from = people.get(person), to = people.get(manager);
      if (from?.status === "deactivated" || to?.status === "deactivated") continue;
      if (from?.managerId) {
        if (from.managerId !== to?.id) throw new ValidationError({ [at]: "Different manager already set." });
        continue;
      }
      if (from && to) {
        edges.set(from.id, to.id);
        if (circular(edges, from.id)) throw new ValidationError({ [at]: "Circular reporting line." });
      }
      counts.reportingLines++;
      if (!apply) continue;
      if (!from || !to) throw new ValidationError({ [at]: "Missing member." });
      await tx.update(members).set({ managerId: to.id }).where(eq(members.id, from.id));
      await audit(tx, access, "member.manager_changed", "member:" + from.id, to.id);
      if (to.role === "approver" && !from.approverId && (from.role === "employee" || from.role === "approver")) {
        const { rows } = await tx.execute<{ ok: boolean }>(sql`select app_set_approver(${from.id}, ${to.id}) as ok`);
        if (!rows[0]?.ok) throw new ValidationError({ [at]: "Cannot assign approver." });
        await audit(tx, access, "member.approver_changed", "member:" + from.id, to.id);
      }
    }
    if (!links.placements.length) return counts;
    await loadAssignments(tx, t, orgId);
    const clients = new Map(t.clients.map((c) => [key(c.name), c]));
    const { rows } = await tx.execute<{ target: string }>(sql`select target from audit_log where org_id = ${orgId} and action = 'assignment.removed'`);
    const removed = new Set(rows.map((r) => r.target));
    for (const { person, clientName, title, at } of links.placements) {
      const client = clients.get(clientName), member = people.get(person);
      const matches = projectsCalled(t.projects.filter((p) => p.clientId === client?.id), title);
      const p = matches[0];
      if (client?.archivedAt || member?.status === "deactivated" || p?.archivedAt) continue;
      if (matches.length > 1 || (apply && client && !p)) throw new ValidationError({ [at]: "Project missing or ambiguous." });
      if (!member || !p) {
        if (apply) throw new ValidationError({ [at]: "Missing project or member." });
        counts.assignments++;
        continue;
      }
      const target = `project:${p.id}/member:${member.id}`;
      if (removed.has(target) || t.assignments.some((a) => a.projectId === p.id && a.memberId === member.id)) continue;
      counts.assignments++;
      if (!apply) continue;
      const [made] = await tx.insert(assignments).values({ orgId, projectId: p.id, memberId: member.id }).returning({ id: assignments.id });
      t.assignments.push({ id: made!.id, orgId, projectId: p.id, memberId: member.id });
      await audit(tx, access, "assignment.created", target);
    }
    return counts;
  }, "clients");
}
