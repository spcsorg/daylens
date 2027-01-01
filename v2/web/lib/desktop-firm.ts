import { chatOn } from "./chat";
import { addToClaude } from "./claude-link";
import {
  approveTimesheets, getCatalog, getDirectory, getFirmAi, getMe, getPeople, getPerson, getReviewer, getTimesheetReview, getTimesheets,
  getWaitingForReviewer, rejectTimesheet, reopenTimesheet, ValidationError,
} from "./data";
import { AccessError, type Session } from "./data/access";
import { validDate } from "./data/catalog";
import { changeConnection } from "./data/claude";
import { myFolders } from "./data/folders";
import { requestWeekChange } from "./data/week-changes";
import { askForProject, decideProject, myProjectRequest, projectInbox, waitingProjects } from "./data/project-requests";
import { getMyRole, getMyWeek, saveMyWeek, type WeekInput } from "./data/my-week";
import type { Me } from "./data/queries";
import { getReportPage } from "./data/reports";
import type { Seen } from "./data/review";
import { localAi, type FirmAi } from "./domain/model";
import { localDate, mondayOf } from "./domain/time";
import { pages } from "./pages";
import { webOrigin } from "./web-config";
import { period } from "./period";
import { serverEvent } from "./serverEvents";
import { serverFailure } from "./serverFailures";

/**
 * The firm's pages as data, for Daylens Enterprise on the desktop. Each one calls the function the web page calls, which
 * checks the person's rights again, so the app can never be given more than the web page would show.
 */

const PAGES = { "my-week": "/my-week", approvals: "/timesheets", clients: "/clients", people: "/people", reports: "/reports", directory: "/directory" } as const;
export type FirmPage = keyof typeof PAGES;

const NO_PAGE = "You don’t have access to this page";

export type Firm = {
  /** What the app may show, in the sidebar's order. */
  pages: FirmPage[];
  /** Approvals waiting for this person. Null when they couldn't be counted. */
  waiting: number | null;
  /** Whether Chat can answer this person through Daylens at all, whatever is left of this month's cap. */
  chat: boolean;
  claudeFirst?: boolean;
  /** The AI the firm picked for Chat, which each person signs in to on their own computer. Nothing of it passes through here. */
  ai: FirmAi | null;
  /** An owner's or admin's rights, and the teams, clients and projects their filters offer. */
  me: Me | null;
  timeZone: string | null;
  /** Where the person adds Daylens to their own Claude, and whether they have. */
  claude?: { url: string; connected: boolean };
};

/** Employees have their own week, approvers the weeks sent to them too, and owners and admins what they were given. */
async function openTo(session: Session): Promise<Firm> {
  const role = await getMyRole(session);
  if (!role) throw new AccessError("You’re not a member of this organisation");
  const own: Firm = { pages: ["my-week"], waiting: 0, chat: false, ai: null, me: null, timeZone: null };
  if (role === "employee") return own;
  if (role === "approver") {
    const reviewer = await getReviewer(session);
    if (!reviewer) return own;
    return { ...own, pages: ["my-week", "approvals"], timeZone: reviewer.timeZone };
  }
  try {
    const { waitingTimesheets, ...me } = await getMe(session);
    const open = pages(me);
    return { ...own, pages: (Object.keys(PAGES) as FirmPage[]).filter((p) => open.includes(PAGES[p])), waiting: waitingTimesheets, me, timeZone: me.org.timeZone };
  } catch (e) {
    // An admin who hasn't been given any team still has a week of their own.
    if (e instanceof AccessError) return own;
    throw e;
  }
}

export async function getFirm(session: Session): Promise<Firm> {
  const pages = await openTo(session);
  const choice = await getFirmAi(session);
  const chat = (choice === "hosted" || choice === "claude-first") && await chatOn(session, undefined, choice);
  const origin = webOrigin();
  const claude = origin && !session.visit ? { url: addToClaude(origin), connected: await changeConnection(session) } : undefined;
  const firm = { ...pages, chat, ai: localAi(choice), ...(chat && choice === "claude-first" && { claudeFirst: true }), ...(claude && { claude }) };
  if (!firm.pages.includes("approvals")) return firm;
  const waiting = await Promise.all([firm.me ? firm.waiting : getWaitingForReviewer(session), waitingProjects(session)])
    .then(([sheets, projects]) => sheets === null ? null : sheets + projects).catch(() => {
    serverFailure("NextRoute");
    return null;
  });
  return { ...firm, waiting };
}

/** Refuses a page that isn't on the person's own list, before anything of it is read or changed. */
async function requirePage(session: Session, page: FirmPage) {
  const { pages, timeZone } = await openTo(session);
  if (!pages.includes(page) || !timeZone) throw new AccessError(NO_PAGE);
  return timeZone;
}

export class RequestError extends Error {}

const ID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

function readQuery(page: string, query: URLSearchParams) {
  const id = (name: string) => {
    const value = query.get(name) || undefined;
    // Reports lists time without a client under a name of its own.
    if (page === "reports" && name === "client" && value === "unattributed") return value;
    if (value && !ID.test(value)) throw new RequestError(name);
    return value;
  };
  const date = query.get("date") || undefined;
  if (date && !validDate(date)) throw new RequestError("date");
  return { date, range: query.get("range") ?? undefined, teamId: id("team"), clientId: id("client"), id: id("id") };
}

/** One page's data, or null when there is no such page. */
export async function readFirmPage(session: Session, page: string, query: URLSearchParams) {
  const { date, range, teamId, clientId, id } = readQuery(page, query);
  if (page === "folders") return { data: await myFolders(session) };
  if (page === "my-week") return { data: await withRequest(session, await getMyWeek(session, date && mondayOf(date))) };

  const base = page === "person" ? "people" : page === "approval" ? "approvals" : page;
  if (!Object.hasOwn(PAGES, base)) return null;
  const today = localDate(Date.now(), await requirePage(session, base as FirmPage));
  const week = period("week", date, today);
  const { from, to } = week;
  switch (page) {
    case "approvals": {
      const queue = await getTimesheets(session, { weekStart: from, teamId });
      const inbox = await projectInbox(session);
      return { period: week, data: inbox.requests.length ? { ...queue, projectInbox: inbox } : queue };
    }
    case "approval":
      if (!id) throw new RequestError("id");
      return { data: await getTimesheetReview(session, id) };
    case "clients":
      return { period: week, data: await getCatalog(session, { from, to }) };
    case "people":
      return { period: week, data: await getPeople(session, { from, to, teamId, clientId }) };
    case "person": {
      if (!id) throw new RequestError("id");
      const shown = period(range === "week" || range === "month" ? range : "day", date, today);
      return { period: shown, data: await getPerson(session, { from: shown.from, to: shown.to, memberId: id }) };
    }
    case "reports": {
      const report = await getReportPage(session, { weekStart: from, teamId, clientId });
      if (typeof report === "string") throw new AccessError(NO_PAGE);
      return { period: period("week", report.data.weekStart, report.now), data: report.data };
    }
    default:
      return { data: await getDirectory(session) };
  }
}

type Body = Record<string, unknown>;
async function withRequest(session: Session, week: Awaited<ReturnType<typeof getMyWeek>>) {
  if (week.role === "owner" || session.visit) return week;
  return { ...week, projectRequest: await myProjectRequest(session, week.weekStart) };
}
const said = (value: unknown) => (typeof value === "string" ? value : "");
/** A timesheet and the version of it the person was looking at. */
const seen = (value: unknown): Seen => {
  const { id, version } = (value ?? {}) as Partial<Seen>;
  if (typeof id !== "string" || !ID.test(id) || !Number.isInteger(version)) throw new RequestError("sheet");
  return { id, version: version! };
};

/** What the app can change, each as the web page's own button does it. */
const ACTIONS: Record<string, (session: Session, body: Body) => Promise<unknown>> = {
  folders: myFolders,
  "request-project": async (session, body) => {
    await askForProject(session, body);
    return withRequest(session, await getMyWeek(session, said(body.weekStart)));
  },
  "review-project": async (session, body) => {
    await decideProject(session, body);
    return {};
  },
  "request-change": async (session, body) => {
    if (!Number.isInteger(body.version)) throw new RequestError("version");
    await requestWeekChange(session, body);
    return withRequest(session, await getMyWeek(session, said(body.weekStart)));
  },
  "my-week": async (session, body) => {
    const input = body as WeekInput;
    const week = await saveMyWeek(session, input);
    if (input.submit) serverEvent("week_submitted");
    return withRequest(session, week);
  },
  approve: async (session, body) => {
    const count = await approveTimesheets(session, Array.isArray(body.sheets) ? body.sheets.map(seen) : []);
    serverEvent("week_approved");
    return { count };
  },
  "send-back": async (session, body) => {
    await rejectTimesheet(session, seen(body.sheet), said(body.comment));
    serverEvent("week_returned");
    return {};
  },
  reopen: async (session, body) => {
    await reopenTimesheet(session, seen(body.sheet), said(body.reason));
    serverEvent("week_reopened");
    return {};
  },
};

/** Makes one change, or null when there is no such change. */
export async function writeFirm(session: Session, action: string, body: unknown) {
  if (!Object.hasOwn(ACTIONS, action)) return null;
  if (action !== "my-week" && action !== "folders" && action !== "request-change" && action !== "request-project") await requirePage(session, "approvals");
  if (typeof body !== "object" || !body || Array.isArray(body)) throw new RequestError("body");
  return { data: await ACTIONS[action]!(session, body as Body) };
}

/** What a refusal says to the person, and nothing about any other failure. */
export function refusal(e: unknown): { status: number; body: { error: string; message?: string; fields?: Record<string, string | undefined> } } | null {
  if (e instanceof ValidationError) return { status: 400, body: { error: "refused", message: e.message, fields: e.fields } };
  if (e instanceof AccessError) return { status: 403, body: { error: "refused", message: e.message } };
  if (e instanceof RequestError) return { status: 400, body: { error: "invalid" } };
  return null;
}
