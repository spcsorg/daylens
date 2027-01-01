"use server";

import { revalidatePath } from "next/cache";
import { addClients, addPerson, addProject, addToTeam, findClients, finishStep, finishTeamStep, saveFirm, setClientBillable, setFirstDay, setPersonRole, setPersonTeam, setWhoSees, takeBack, ValidationError } from "@/lib/data";
import { AccessError, type Session } from "@/lib/data/access";
import { editDirectory } from "@/lib/data/directory";
import type { Found, Search } from "@/lib/data/team-setup";
import { SETUP_STEPS, TEAM_STEPS, type AccessLevel } from "@/lib/domain/model";
import { ROLES } from "@/lib/domain/roles";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export type Result = { ok: true; id?: string } | { ok: false; message: string; field?: string };

const str = (x: unknown) => (typeof x === "string" ? x : "");
const strs = (x: unknown) => (Array.isArray(x) ? x.map(str).filter(Boolean) : []);
const given = (role: unknown) => {
  const known = ROLES.find((r) => r.value === role);
  if (!known) throw new ValidationError({ role: "Pick a role." });
  return known.value;
};

async function run(write: (session: Session) => Promise<string | void>): Promise<Result> {
  const session = await requireSession();
  try {
    const id = await write(session);
    return { ok: true, id: id ?? undefined };
  } catch (e) {
    if (e instanceof ValidationError) return { ok: false, message: e.message, field: Object.keys(e.fields)[0] };
    if (e instanceof AccessError) return { ok: false, message: `${e.message}.` };
    serverFailure("SetupWrite");
    return { ok: false, message: "We couldn’t save that. Check your connection and try again." };
  } finally {
    revalidatePath("/", "layout");
  }
}

export async function finish(step: string) {
  return run(async (s) => {
    const known = SETUP_STEPS.find((x) => x === step);
    if (!known) throw new ValidationError({ form: "That isn’t a step of setup." });
    await finishStep(s, known);
  });
}

/** The same, for a director's own team. */
export async function finishTeam(step: string) {
  return run(async (s) => {
    const known = TEAM_STEPS.find((x) => x === step);
    if (!known) throw new ValidationError({ form: "That isn’t a step of setup." });
    await finishTeamStep(s, known);
  });
}

/** What a director finds as they type, or null when it couldn't be looked up. */
export async function searchClients(q: string): Promise<Search | null> {
  const session = await requireSession();
  return findClients(session, str(q)).catch(() => {
    serverFailure("SetupWrite");
    return null;
  });
}

/** Adds the client they picked, or a new one. `near` is one it may already be, which they answer first. */
export async function addTeamClient(what: ({ key: string } | { name: string }) & { sure?: boolean }): Promise<Result & { near?: Found }> {
  let near: Found | undefined;
  const r = await run(async (s) => {
    const added = await addToTeam(s, { ...("key" in what ? { key: str(what.key) } : { name: str(what.name) }), sure: what.sure === true });
    if ("id" in added) return added.id;
    near = added.near;
  });
  return { ...r, near };
}

export async function removeTeamClient(id: string) {
  return run((s) => takeBack(s, str(id)));
}

type YourFirm = { name?: string; shortName?: string; teams: { renamed: Record<string, string>; removed: string[]; added: string[] } };

/** Only the fields that are there are changed. */
export async function saveYourFirm(input: YourFirm) {
  return run((s) => saveFirm(s, {
    ...(input.name !== undefined && { name: str(input.name) }),
    ...(input.shortName !== undefined && { shortName: str(input.shortName) }),
    teams: {
      renamed: Object.fromEntries(Object.entries(input.teams?.renamed ?? {}).map(([id, name]) => [id, str(name)])),
      removed: strs(input.teams?.removed),
      added: strs(input.teams?.added),
    },
  }));
}

export async function firstDay(date: string) {
  return run((s) => setFirstDay(s, str(date)));
}

export async function newProject(clientId: string, name: string) {
  return run((s) => addProject(s, str(clientId), str(name)));
}

export async function newClients(rows: { name: string; code: string; billable: boolean; private: boolean; teamIds: string[]; projects: string[] }[]) {
  return run((s) => addClients(s, rows.map((c) => ({
    name: str(c.name), code: str(c.code), billable: c.billable === true, private: c.private === true, teamIds: strs(c.teamIds), projects: strs(c.projects),
  }))));
}

export async function billable(clientId: string, on: boolean) {
  return run((s) => setClientBillable(s, str(clientId), on === true));
}

export async function personTeam(id: string, teamId: string | null) {
  return run((s) => setPersonTeam(s, str(id), str(teamId) || null));
}

export async function personRole(id: string, role: string, teamId: string | null) {
  return run((s) => setPersonRole(s, str(id), given(role), str(teamId) || null));
}

/** Adds a few people, one after another, and answers for each. */
export async function newPeople(rows: { name: string; email: string; role: string; teamId: string | null }[]) {
  const answers: Result[] = [];
  for (const p of rows) answers.push(await run((s) => addPerson(s, { name: str(p.name), email: str(p.email), role: given(p.role), teamId: str(p.teamId) || null })));
  return answers;
}

const level = (x: unknown): AccessLevel | null => {
  if (x === null || x === "statistics" || x === "everything") return x;
  throw new ValidationError({ form: "Pick Nothing, Statistics or Everything." });
};

/** What a few people see, one after another, with an answer for each. */
export async function whoSees(rows: { id: string; firm?: AccessLevel | null; teams: Record<string, AccessLevel | null> }[]) {
  const answers: Result[] = [];
  for (const x of rows) {
    answers.push(await run((s) => setWhoSees(s, str(x.id), {
      ...(x.firm !== undefined && { firm: level(x.firm) }),
      teams: Object.fromEntries(Object.entries(x.teams ?? {}).map(([id, to]) => [id, level(to)])),
    })));
  }
  return answers;
}

export async function personApprover(id: string, approverId: string | null) {
  return run(async (s) => {
    await editDirectory(s, { kind: "approver", memberId: str(id), approverId: str(approverId) || null });
  });
}
