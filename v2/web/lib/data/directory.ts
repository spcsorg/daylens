import { and, eq, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import { clientAssignments, teamMembers } from "../db/schema";
import { localDate } from "../domain/time";
import { AccessError, requireMemberInScope, requirePower, type Session } from "./access";
import { asWriter, audit, putOnClient, takeOffClient, ValidationError } from "./catalog";

const NOT_ON_IT = "On the Clients page";

export type DirectoryEdit =
  | { kind: "team"; memberId: string; teamId: string | null }
  | { kind: "approver"; memberId: string; approverId: string | null }
  | { kind: "client"; memberId: string; clientId: string; assigned: boolean }
  | { kind: "createTeam"; name: string };

/**
 * Gives someone a client, or takes it away. Someone who isn't on any of its projects goes on the open ones, so there is
 * something to put their hours on; those they were given by name go with the client. Says which team still has them on it.
 */
export async function giveClient(session: Session, input: Extract<DirectoryEdit, { kind: "client" }>, db: Db = appDb()): Promise<string | null> {
  const { memberId, clientId, assigned } = input;
  if (!assigned) {
    await editDirectory(session, input, db);
    await takeOffClient(session, clientId, { memberId }, db);
    return asAdmin(db, session.memberId, async (tx) => {
      const { rows } = await tx.execute<{ name: string }>(sql`select t.name from teams t join team_members m on m.org_id = t.org_id and m.team_id = t.id
        where m.member_id = ${memberId} and exists (select 1 from assignments a join projects p on p.org_id = a.org_id and p.id = a.project_id
          where a.org_id = t.org_id and a.team_id = t.id and p.client_id = ${clientId} and p.archived_at is null) order by t.name limit 1`);
      return rows[0]?.name ?? null;
    });
  }
  try {
    await editDirectory(session, input, db);
  } catch (e) {
    if (!(e instanceof ValidationError) || !e.fields.clientId?.startsWith(NOT_ON_IT)) throw e;
    await putOnClient(session, clientId, { memberId }, db);
    await editDirectory(session, input, db);
  }
  return null;
}

export function editDirectory(session: Session, input: DirectoryEdit, db: Db = appDb()) {
  // Settings checks who names this approver before changing their role.
  const approver = input.kind === "approver" && input.approverId ? { memberId: input.approverId } : undefined;
  return asWriter(session, db, async (tx, t, access) => {
    if (access.teamIds !== null) throw new AccessError("You need admin access to the whole firm.");
    requirePower(access, "add");
    const orgId = access.org.id;
    if (input.kind === "createTeam") {
      const name = input.name.trim();
      if (!name || name.length > 120) throw new ValidationError({ name: "Enter a team name of up to 120 characters." });
      if (t.teams.some((x) => x.name.trim().toLowerCase() === name.toLowerCase())) {
        throw new ValidationError({ name: "There’s already a team with that name." });
      }
      const result = await tx.execute<{ id: string }>(sql`insert into teams (org_id, name) values (${orgId}, ${name}) returning id`);
      const id = result.rows[0]!.id;
      await audit(tx, access, "team.created", `team:${id}`, name);
      return id;
    }

    const { memberId } = input;
    const person = requireMemberInScope(t, access, memberId);
    if (person.role !== "employee" && person.role !== "approver") throw new AccessError("Admin access is managed in Settings.");
    const target = `member:${memberId}`;
    if (input.kind === "team") {
      const { teamId } = input;
      if (teamId !== null && !t.teams.some((x) => x.id === teamId && !x.leadId)) throw new ValidationError({ teamId: "Choose a team in this firm." });
      const current = t.teamMembers.filter((r) => r.memberId === memberId && !t.teams.find((x) => x.id === r.teamId)?.leadId);
      if (teamId === null ? !current.length : current.length === 1 && current[0]!.teamId === teamId) return;
      await tx.delete(teamMembers).where(and(eq(teamMembers.orgId, orgId), eq(teamMembers.memberId, memberId)));
      if (teamId) await tx.insert(teamMembers).values({ orgId, teamId, memberId });
      await audit(tx, access, "member.teams_changed", target, teamId ?? "No team");
    } else if (input.kind === "approver") {
      const { approverId } = input;
      if (approverId !== null && (approverId === memberId || !t.members.some((m) => m.id === approverId && m.role === "approver" && m.status === "active"))) {
        throw new ValidationError({ approverId: "Choose another active approver in this firm." });
      }
      if ((person.approverId ?? null) === approverId) return;
      const result = await tx.execute<{ changed: boolean }>(sql`select app_set_approver(${memberId}, ${approverId}) as changed`);
      if (!result.rows[0]?.changed) throw new ValidationError({ approverId: "That assignment is no longer available." });
      await audit(tx, access, "member.approver_changed", target, approverId ?? "No approver");
    } else if (input.kind === "client") {
      const { clientId, assigned } = input;
      if (typeof assigned !== "boolean" || !t.clients.some((c) => c.id === clientId && !c.archivedAt)) {
        throw new ValidationError({ clientId: "Choose an active client in this firm." });
      }
      if (assigned) {
        const today = localDate(Date.now(), access.org.policy.timeZone);
        const eligible = await tx.execute(sql`select 1 from projects p join assignments a on a.org_id = p.org_id and a.project_id = p.id
          where p.org_id = ${orgId} and p.client_id = ${clientId} and p.archived_at is null
            and (a.member_id = ${memberId} or exists (select 1 from team_members tm where tm.org_id = a.org_id and tm.team_id = a.team_id and tm.member_id = ${memberId}))
            and (a.starts_at is null or a.starts_at <= ${today}::date) and (a.ends_at is null or a.ends_at >= ${today}::date) limit 1`);
        if (!eligible.rowCount) throw new ValidationError({ clientId: `${NOT_ON_IT}, put this person on an open project for this client first.` });
      }
      const result = assigned
        ? await tx.insert(clientAssignments).values({ orgId, memberId, clientId }).onConflictDoNothing()
        : await tx.delete(clientAssignments).where(and(eq(clientAssignments.orgId, orgId), eq(clientAssignments.memberId, memberId), eq(clientAssignments.clientId, clientId)));
      if (result.rowCount) await audit(tx, access, assigned ? "client.assigned" : "client.unassigned", target, clientId);
    } else throw new ValidationError({ form: "Choose a directory change." });
  }, input.kind === "createTeam" ? "create" : input.kind === "team" ? input : approver);
}
