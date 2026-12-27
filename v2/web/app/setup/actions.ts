"use server";

import { revalidatePath } from "next/cache";
import { addClients, addPerson, addProject, finishStep, setClientBillable, setFirstDay, setPersonRole, setPersonTeam, ValidationError } from "@/lib/data";
import { AccessError, type Session } from "@/lib/data/access";
import { editDirectory } from "@/lib/data/directory";
import { SETUP_STEPS } from "@/lib/domain/model";
import { ROLES } from "@/lib/domain/roles";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export type Result = { ok: true; id?: string } | { ok: false; message: string };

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
    if (e instanceof ValidationError) return { ok: false, message: e.message };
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

export async function personApprover(id: string, approverId: string | null) {
  return run(async (s) => {
    await editDirectory(s, { kind: "approver", memberId: str(id), approverId: str(approverId) || null });
  });
}
