"use server";

import { revalidatePath } from "next/cache";
import { saveOdoo, setAccess, setFirmAi, setLeaveSync, syncLeaveNow, setMemberActive, updateMember, updatePolicy, ValidationError } from "@/lib/data";
import { AccessError, type Session } from "@/lib/data/access";
import { saveChatCap } from "@/lib/chat";
import { importSales } from "@/lib/data/odoo-sales";
import { setAppExclusion } from "@/lib/data/settings";
import type { Fields } from "@/lib/data/catalog";
import { disconnectClaude } from "@/lib/data/claude";
import type { AccessLevel, ChatChoice } from "@/lib/domain/model";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export type Result = { ok: true } | { ok: false; message: string; fields?: Fields };

const str = (x: unknown) => (typeof x === "string" ? x : "");
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : []);
const nums = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is number => typeof v === "number") : []);
const num = (x: unknown) => (typeof x === "number" ? x : NaN);

/** Settings change what every screen counts, so each save re-reads the whole dashboard. */
async function run(what: string, write: (session: Session) => Promise<unknown>): Promise<Result> {
  const session = await requireSession();
  try {
    await write(session);
    return { ok: true };
  } catch (e) {
    if (e instanceof ValidationError) return { ok: false, message: e.message, fields: e.fields };
    if (e instanceof AccessError) return { ok: false, message: `Couldn’t ${what}. ${e.message}.` };
    serverFailure("SettingsWrite");
    return { ok: false, message: `Couldn’t ${what}: Daylens didn’t answer. Try again.` };
  } finally {
    revalidatePath("/", "layout");
  }
}

export async function changeAppExclusion(name: string, exclude: boolean) {
  return run("change the recording policy", (s) => setAppExclusion(s, str(name), exclude));
}

export async function savePolicy(input: { timeZone?: unknown; coreStart?: unknown; coreEnd?: unknown; workingDays?: unknown; leaveTypes?: unknown; deadlineDay?: unknown; deadlineTime?: unknown; activityMonths?: unknown; timesheetYears?: unknown }) {
  return run("save the policy", (s) =>
    updatePolicy(s, {
      timeZone: str(input.timeZone), coreStart: num(input.coreStart), coreEnd: num(input.coreEnd), workingDays: nums(input.workingDays), leaveTypes: strs(input.leaveTypes),
      deadlineDay: num(input.deadlineDay), deadlineTime: num(input.deadlineTime),
      retention: {
        ...(input.activityMonths !== undefined && { activityMonths: num(input.activityMonths) }),
        ...(input.timesheetYears !== undefined && { timesheetYears: num(input.timesheetYears) }),
      },
    }),
  );
}

export async function pickAi(ai: unknown) {
  return run("change Chat", (s) => setFirmAi(s, ai as ChatChoice | null));
}

export async function saveCap(firm: number, person: number) {
  return run("save the limits", (s) => saveChatCap(s, { firm: num(firm), person: num(person) }));
}

export async function saveMember(id: string, input: { role?: unknown; teamIds?: unknown }) {
  const role = str(input.role);
  return run("save the change", (s) =>
    updateMember(s, str(id), {
      role: role === "owner" || role === "admin" || role === "approver" || role === "employee" ? role : ("" as "employee"),
      teamIds: strs(input.teamIds),
    }),
  );
}

export async function saveAccess(id: string, input: { hr?: unknown; firm?: unknown; teams?: unknown; leave?: unknown; approve?: unknown; export?: unknown; add?: unknown }) {
  return run("save their access", (s) =>
    setAccess(s, str(id), {
      hr: input.hr === true,
      firm: (input.firm ?? null) as AccessLevel | null,
      teams: (input.teams && typeof input.teams === "object" ? input.teams : {}) as Record<string, AccessLevel>,
      leave: input.leave === true, approve: input.approve === true, export: input.export === true, add: input.add === true,
    }),
  );
}

export async function setActive(id: string, active: boolean) {
  return run(active ? "reactivate them" : "deactivate them", (s) => setMemberActive(s, str(id), active === true));
}

export async function switchLeaveSync(on: boolean) {
  return run("bring in leave from Odoo", (s) => setLeaveSync(s, on === true));
}

export async function bringInLeave() {
  return run("bring in leave from Odoo", (s) => syncLeaveNow(s));
}

export async function bringInSales() {
  let message = "";
  const result = await run("bring in sales orders", async (session) => {
    const { projects, tasks, skipped } = await importSales(session);
    message = projects || tasks
      ? `Added ${projects} ${projects === 1 ? "project" : "projects"} and ${tasks} ${tasks === 1 ? "task" : "tasks"}.`
      : "No new projects or tasks.";
    if (skipped) message += ` ${skipped} ${skipped === 1 ? "order has" : "orders have"} no active project. Check the service on the order in Odoo.`;
  });
  return result.ok ? { ok: true as const, message } : result;
}

export async function saveOdooConnection(input: { url?: unknown; database?: unknown; login?: unknown; apiKey?: unknown }) {
  return run("save the Odoo connection", (s) => saveOdoo(s, { url: str(input.url), database: str(input.database), login: str(input.login), apiKey: str(input.apiKey) }));
}

export async function disconnect() {
  return run("disconnect Claude", (s) => disconnectClaude(s));
}
