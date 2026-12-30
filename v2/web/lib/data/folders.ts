import { and, eq, inArray, isNull } from "drizzle-orm";
import { localAi } from "../domain/model";
import { appDb } from "../db/client";
import { clientTeams, folderChoices, members, orgs, teamMembers, teams } from "../db/schema";
import { catalog } from "../desktop-sync";
import { AccessError, type Session } from "./access";
import { ValidationError } from "./catalog";

/** The same assignments as sync, without reading activity, device state or a timesheet. */
export function myFolders({ memberId }: Session, input?: Record<string, unknown>) {
  return appDb().transaction(async (tx) => {
    const [me] = await tx.select({ orgId: members.orgId, policy: orgs.policy })
      .from(members).innerJoin(orgs, eq(orgs.id, members.orgId))
      .where(and(eq(members.id, memberId), eq(members.status, "active"), eq(members.support, false)))
      .for("share", { of: members });
    if (!me) throw new AccessError("Sign in again to see your folders.");
    const { orgId, policy } = me;
    const ai = localAi(policy.ai);
    const departments = await tx.select({ id: teams.id, name: teams.name }).from(teams)
      .innerJoin(teamMembers, and(eq(teamMembers.orgId, orgId), eq(teamMembers.teamId, teams.id)))
      .where(and(eq(teams.orgId, orgId), isNull(teams.departmentId), eq(teamMembers.memberId, memberId)))
      .orderBy(teams.name, teams.id);
    const { clients: assigned } = await catalog(tx, { orgId, memberId }, policy.timeZone);
    const eligible = new Set(assigned.map((c) => c.id));
    const links = departments.length && eligible.size ? await tx.select().from(clientTeams).where(and(
      eq(clientTeams.orgId, orgId), inArray(clientTeams.teamId, departments.map((t) => t.id)), inArray(clientTeams.clientId, [...eligible]),
    )) : [];
    const byClient = Map.groupBy(links, (row) => row.clientId);
    const clients = assigned.map(({ id, name, code }) => ({ id, name, code, departments: byClient.get(id)?.map((r) => r.teamId) ?? [] }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
    if (input) {
      const { departmentId, clientIds } = input;
      if (Object.keys(input).some((k) => k !== "departmentId" && k !== "clientIds") ||
          (departmentId !== null && (typeof departmentId !== "string" || !departments.some((d) => d.id === departmentId))) ||
          !Array.isArray(clientIds) || clientIds.length > eligible.size || new Set(clientIds).size !== clientIds.length ||
          !clientIds.every((id) => typeof id === "string" && eligible.has(id))) {
        throw new ValidationError({ form: "Your assignments changed. Refresh your folders and try again." });
      }
      const selected = { departmentId, clientIds };
      await tx.insert(folderChoices).values({ orgId, memberId, ...selected })
        .onConflictDoUpdate({ target: folderChoices.memberId, set: selected });
      return { ai, departments, clients, selected };
    }
    const [choice] = await tx.select().from(folderChoices).where(and(eq(folderChoices.orgId, orgId), eq(folderChoices.memberId, memberId)));
    const departmentId = departments.find((d) => d.id === choice?.departmentId)?.id ?? null;
    const clientIds = choice?.clientIds.filter((id) => eligible.has(id)) ?? [];
    return { ai, departments, clients, selected: { departmentId, clientIds } };
  });
}
