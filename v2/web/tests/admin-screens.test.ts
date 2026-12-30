import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ClientsScreen, workersOn } from "@/app/(admin)/clients/ClientsScreen";
import { clientSentence, ClientSummaryView } from "@/app/(admin)/clients/summary/ClientSummary";
import { ActiveNow, leadSentence } from "@/app/(admin)/overview/Overview";
import { PeopleTable } from "@/app/(admin)/people/PeopleTable";
import { personSentence, PersonWeek } from "@/app/(admin)/people/[id]/PersonWeek";
import { TimesheetsScreen, WeekList } from "@/app/(admin)/timesheets/TimesheetsScreen";
import { Filters } from "@/app/ui/Filters";
import { Sidebar } from "@/app/ui/Sidebar";
import { clientTones } from "@/lib/colors";
import type { ClientFacts } from "@/lib/data/client-summary";

const path = vi.hoisted(() => ({ current: "/", search: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current, useSearchParams: () => new URLSearchParams(path.search), useRouter: () => ({}) }));

// The fixtures carry only what each screen reads, so they are cast to its props.
const render = (component: FunctionComponent<never>, props: unknown) => renderToStaticMarkup(createElement(component as FunctionComponent<object>, props as object));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const H = 3600;

describe("the sidebar", () => {
  const sidebar = (at: string, scope: string[] | null = null) => {
    path.current = at;
    return render(Sidebar, { org: "Kivu Advisory", admin: { name: "Aline Keza", scope }, waiting: 3, signOut: null, pages: ["/overview", "/my-week", "/attendance", "/people", "/directory", "/timesheets", "/reports", "/intelligence", "/clients", "/settings"] });
  };

  it("lists the firm's pages in the Polished order, with Approvals counting what's waiting", () => {
    const rail = sidebar("/overview").split('class="rail-links"')[1]!.split('class="admin"')[0]!;
    const links = [...rail.matchAll(/class="nav"[^>]*>.*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(links).toEqual(["Firm", "My week", "Attendance and leave", "People report", "People", "Clients", "Approvals", "Reports", "Intelligence"]);
    expect(sidebar("/overview")).toMatch(/Approvals<\/span><span class="count"[^>]*>3</);
    expect(sidebar("/overview")).not.toContain("Timesheets");
  });

  it("calls the first page Team for a team admin, and names the current page in the phone's top bar", () => {
    expect(sidebar("/overview", ["Accounting"])).toContain("<span>Team</span>");
    expect(sidebar("/overview", ["Accounting"])).not.toMatch(/\bMy (Team|Firm)\b/);
    expect(sidebar("/timesheets")).toMatch(/class="topbar-title">Approvals</);
    expect(sidebar("/clients/summary")).toMatch(/class="topbar-title">Client summary</);
  });

  it("marks Clients and Intelligence as the page you're on, and lists each page once", () => {
    const here = (at: string) => [...sidebar(at).matchAll(/aria-current="page"[^>]*>.*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(here("/clients")).toEqual(["Clients"]);
    expect(here("/clients/summary")).toEqual(["Clients"]);
    expect(here("/directory")).toEqual(["People"]);
    expect(here("/intelligence")).toEqual(["Intelligence"]);
    expect(sidebar("/overview").match(/href="\/clients"/g)).toHaveLength(1);
  });
});

describe("Firm", () => {
  it("leads with one sentence of hours, the people who logged them, billable hours and the top client", () => {
    const o = {
      people: 52, logged: 40, totalSeconds: 276 * H, billableSeconds: 209 * H,
      byClient: [{ id: "c0", name: "Firm admin", billable: false, seconds: 90 * H }, { id: "c1", name: "Lakeside Breweries", billable: true, seconds: 74 * H }],
    };
    expect(leadSentence(o, true)).toBe("276.00 h logged by 40 people so far, 209.00 h of it billable. Lakeside Breweries leads with 74.00 h.");
    expect(leadSentence({ ...o, logged: 1, billableSeconds: 0, byClient: [] }, false)).toBe("276.00 h logged by 1 person, none of it billable.");
  });

  it("marks the filter row once a filter is in the address, so a phone shows it and its Clear filters", () => {
    const filters = (search: string) => {
      path.search = search;
      const html = render(Filters, { filters: [{ key: "team", label: "Team", all: "All teams", options: [{ value: "t1", label: "Accounting" }] }] });
      path.search = "";
      return html;
    };
    expect(filters("")).not.toContain("data-set");
    expect(filters("team=t1")).toContain('class="filters" data-set="true"');
    expect(text(filters("team=t1"))).toContain("Clear filters");
  });

  it("says in one line that no one is working, not an empty list", () => {
    const html = render(ActiveNow, { o: { active: [], activeCount: 0, people: 12 } });
    expect(text(html)).toContain("No one’s working right now.");
    expect(html).not.toContain("Everyone");
  });
});

describe("the People report", () => {
  const row = (name: string, timesheet: string | null) => ({
    memberId: name, name, title: "Associate", teams: ["Accounting"], seconds: 30 * H, billableShare: 0.8,
    idleSeconds: 600, unattributedSeconds: 0, timesheet,
  });
  const html = render(PeopleTable, {
    rows: [row("Aline Keza", "rejected"), row("Eric Mugabo", "missing")], sort: "seconds", dir: "desc",
    sortHref: () => "/people", personHref: (id: string) => `/people/${id}`,
  });

  it("says a returned timesheet was sent back, and shows a missing one as a hollow ring with Not started", () => {
    expect(html).toContain('class="status rejected">Sent back<');
    expect(html).toContain('class="status missing">Not started<');
    expect(html).not.toContain("Rejected");
  });

  it("heads its columns in plain words and gives the phone one row per person with hours and billable", () => {
    expect(html).toContain(">No project<");
    for (const gone of ["Core hours", "Evenings"]) expect(html).not.toContain(gone);
    expect(text(html)).toContain("Accounting · Sent back 30.00 h 80% billable");
  });
});

describe("a person's week", () => {
  const timesheet = { status: "rejected", submittedAt: null, hours: 7.5, projects: 1 };
  const days = Array.from({ length: 7 }, (_, i) => ({ date: `2026-11-${16 + i}`, seconds: 0, topProjectId: null }));
  const projects = { p1: { clientId: "c1", clientName: "Lakeside Breweries", name: "Year-end audit", internal: false }, p2: { clientId: "c0", clientName: "Kivu Advisory", name: "Firm admin", internal: true } };

  it("sums it up in one sentence: hours, billable, where most of it went and the timesheet", () => {
    const data = { totals: { seconds: 7.5 * H, billableSeconds: 6 * H }, byProject: [{ projectId: "p1", seconds: 7 * H }, { projectId: "p2", seconds: 0.5 * H }], projects, timesheet };
    expect(personSentence(data as never, "this week", true)).toBe("7.50 h this week, 6.00 h billable, almost all on Lakeside Breweries. Timesheet sent back.");
    expect(personSentence({ ...data, totals: { seconds: 0, billableSeconds: 0 } } as never, "this week", true)).toBe("Nothing recorded this week.");
  });

  it("gives days with time the room, shrinks empty ones, and shows a short block's title alone", () => {
    const at = (h: number, m = 0) => Date.UTC(2026, 10, 16, h, m);
    const data = {
      totals: { seconds: 3.33 * H }, byProject: [{ projectId: "p1", seconds: 3.33 * H }], projects, timesheet, days,
      entries: [
        { kind: "work", start: at(9), end: at(12), label: "Stock count", projectId: "p1", parts: [] },
        { kind: "work", start: at(14), end: at(14, 20), label: "Call with finance", projectId: "p1", parts: [] },
      ],
    };
    const html = render(PersonWeek, { data, tz: "UTC", from: "2026-11-16", today: "2026-11-18", workingDays: [1, 2, 3, 4, 5], tone: clientTones([{ id: "c1", code: "LKB", billable: true }]) });
    expect(html).toContain("grid-template-columns:56px minmax(0, 1fr) 64px 64px 64px 64px");
    expect(html).toMatch(/data-tone="1"[^>]*><b>Stock count<\/b><small>3.00 h<\/small>/);
    expect(html).toMatch(/<b>Call with finance<\/b><\/button>/);
  });

  it("on a phone, shows the days as chips and the chosen day's blocks as a list: today, else the first day with time", () => {
    const at = (day: number, h: number, m = 0) => Date.UTC(2026, 10, day, h, m);
    const data = {
      totals: { seconds: 3 * H }, byProject: [{ projectId: "p1", seconds: 3 * H }], projects, timesheet, days,
      entries: [
        { kind: "work", start: at(16, 8, 30), end: at(16, 9), label: "Planning meeting", projectId: "p1", parts: [] },
        { kind: "work", start: at(18, 9), end: at(18, 10, 30), label: "Cut-off testing", projectId: "p1", parts: [] },
        { kind: "work", start: at(18, 13), end: at(18, 14), label: "Firm admin", projectId: "p2", parts: [] },
      ],
    };
    const tone = clientTones([{ id: "c1", code: "LKB", billable: true }]);
    const phone = (today: string) => {
      const html = render(PersonWeek, { data, tz: "UTC", from: "2026-11-16", today, workingDays: [1, 2, 3, 4, 5], tone });
      return html.split('<div class="week-phone">')[1]!.split('<div class="week"')[0]!;
    };
    const chips = (html: string) => [...html.matchAll(/class="week-chip[^"]*" aria-pressed="(true|false)"><span>([^<]+)<\/span><b>([^<]+)<\/b>/g)].map((m) => `${m[2]} ${m[3]}${m[1] === "true" ? " *" : ""}`);
    const rows = (html: string) => text(html.split('<div class="week-list">')[1] ?? "").trim();

    const wednesday = phone("2026-11-18");
    expect(chips(wednesday)).toEqual(["Mon 16 0.50 h", "Tue 17 0.00 h", "Wed 18 2.50 h *", "Thu 19 0.00 h", "Fri 20 0.00 h"]);
    expect(wednesday).toContain('class="week-chip today"');
    expect(rows(wednesday)).toBe("9:00 Cut-off testing 1.50 h 1:00 Firm admin 1.00 h");
    expect(wednesday).toMatch(/class="week-row" data-tone="1" data-hour="2026-11-18-0"/);

    const later = phone("2026-11-30");
    expect(chips(later)[0]).toBe("Mon 16 0.50 h *");
    expect(rows(later)).toBe("8:30 Planning meeting 0.50 h");
  });

  it("says which day a timesheet was sent on in the firm's time zone, not UTC", () => {
    const sent = { ...timesheet, status: "submitted", submittedAt: Date.UTC(2026, 10, 20, 23, 30) };
    const data = { totals: { seconds: 0 }, byProject: [], projects, timesheet: sent, days, entries: [] };
    const html = render(PersonWeek, { data, tz: "Africa/Kigali", from: "2026-11-16", today: "2026-11-23", workingDays: [1, 2, 3, 4, 5], tone: clientTones([]) });
    expect(html).toContain("sent Sat 21 Nov, 1:30 AM.");
  });
});

describe("the Client summary", () => {
  const facts = {
    client: "Lakeside Breweries", from: "2026-11-01", to: "2026-11-30", people: 26, workedSeconds: 74 * H, billableSeconds: 74 * H,
    projects: [{ name: "Year-end audit", seconds: 60 * H, approvedSeconds: 60 * H }, { name: "Tax review", seconds: 14 * H, approvedSeconds: 14 * H }],
    otherProjects: null, members: [{ name: "Aline Keza", seconds: 20 * H }], otherMembers: { count: 21, seconds: 30 * H },
    approvedSeconds: 74 * H, notApprovedSeconds: 0, notes: [{ project: "Year-end audit", texts: ["Counted the stock"] }],
  } as unknown as ClientFacts;

  it("names the client, dates and approval in one sentence, then four numbers and the rest as others", () => {
    expect(clientSentence(facts)).toBe("Lakeside Breweries, 1 – 30 November. All of it approved.");
    expect(clientSentence({ ...facts, notApprovedSeconds: 4 * H, approvedSeconds: 70 * H })).toBe("Lakeside Breweries, 1 – 30 November. 70.00 h approved, 4.00 h not yet.");
    const html = text(render(ClientSummaryView, { facts }));
    for (const label of ["Tracked", "Billable", "Approved on timesheets", "Projects"]) expect(html).toContain(label);
    expect(html).toContain("All of it");
    expect(html).toContain("Every week approved");
    expect(html).toContain("21 others");
    expect(html).toContain("Counted the stock");
  });
});

describe("Clients", () => {
  const buttons = (html: string, name: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].filter((m) => text(m[1]!).trim() === name).length;
  const teams = [{ id: "a", name: "Accounting" }, { id: "t", name: "Tax" }];
  const list = (clients: unknown[], more = {}) => render(ClientsScreen, { data: { firm: "Kestrel", you: "Paul Mwangi", canEdit: true, showsHours: true, clients, teams, teamLists: teams, assignable: { teams: [], members: [] }, ...more } });
  const client = { id: "c1", name: "Lakeside Breweries", code: "LKB", billable: true, private: false, aliases: [], domains: [], emailDomains: [], archived: false, seconds: 0, teamIds: ["a"], projects: [] as unknown[] };
  const project = { id: "p1", clientId: "c1", name: "Year-end audit", code: "LKB-24", billable: true, keywords: ["stock count"], archived: false, seconds: 74 * H, people: 6, assignments: [] as unknown[] };
  const on = (who: string, name: string, more = {}) => ({ id: who, who, name, team: false, known: true, past: false, startsAt: null, endsAt: null, editable: true, ...more });

  it("offers Add clients once: in the middle until there are clients, then at the top", () => {
    const middle = (html: string) => html.split('class="empty"')[1] ?? "";
    expect([buttons(list([]), "Add clients"), buttons(middle(list([])), "Add clients")]).toEqual([1, 1]);
    expect([buttons(list([client]), "Add clients"), middle(list([client]))]).toEqual([1, ""]);
    expect(buttons(list([client], { canEdit: false }), "Add clients")).toBe(0);
  });

  it("says there are no clients yet in one sentence, without explaining the app", () => {
    const html = text(list([]));
    expect(html).toContain("No clients yet.");
    expect(html).not.toContain("starts matching");
  });

  it("lists each client under its teams, with its colour, projects, lock and who works on it", () => {
    const html = list([
      { ...client, teamIds: ["a", "t"], private: true, projects: [{ ...project, assignments: [on("team:a", "Accounting", { team: true }), on("member:m", "Aline Keza"), on("member:n", "Eric Mugabo", { past: true })] }] },
      { ...client, id: "c2", name: "Mara Coffee", code: "MCE", teamIds: [] },
    ]);
    expect(text(html).replace(/\s+/g, " ")).toMatch(/Accounting 1 Lakeside Breweries LKB Year-end audit Accounting AK Tax 1 Lakeside Breweries LKB Year-end audit Accounting AK No team 1 Mara Coffee MCE/);
    expect(html).toContain('class="tone-dot" data-tone="1"');
    expect(html).toContain('aria-label="Private"');
    expect(html).toContain('title="Aline Keza"');
    expect(html).not.toContain("Eric Mugabo");
  });

  it("names the teams on a client, says Everyone when it's all of them, and keeps faces for people", () => {
    const [audit, tax, lead] = [on("team:a", "Accounting", { team: true }), on("team:t", "Tax", { team: true }), on("team:l", "Paul’s team", { team: true })];
    const cell = (assignments: unknown[]) => {
      const inside = list([{ ...client, projects: [{ ...project, assignments }] }]).split('class="client-workers"')[1]!.split("</td>")[0]!;
      return [text(inside.slice(1)).replace(/\s+/g, " ").trim(), inside.split('class="avatar').length - 1];
    };
    expect(cell([audit])).toEqual(["Accounting", 0]);
    expect(cell([audit, lead])).toEqual(["Accounting, Paul’s team", 0]);
    expect(cell([tax, audit])).toEqual(["Everyone", 0]);
    expect(cell([tax, audit, on("member:m", "Aline Keza")])).toEqual(["Everyone AK", 1]);
    expect(cell([on("member:m", "Aline Keza")])).toEqual(["AK", 1]);
    expect(cell([])).toEqual(["", 0]);
  });

  it("says which projects someone is on only when it isn't all of them", () => {
    const [aline, eric] = [on("member:m", "Aline Keza"), on("member:n", "Eric Mugabo")];
    const projects = [{ ...project, assignments: [eric, aline] }, { ...project, id: "p2", name: "VAT review", assignments: [aline] }, { ...project, id: "p3", archived: true }];
    expect(workersOn({ ...client, projects } as never).map((w) => [w.name, w.projects])).toEqual([["Aline Keza", []], ["Eric Mugabo", ["Year-end audit"]]]);
  });

  it("shows how Daylens spots a project when it's opened", () => {
    const html = text(render(ClientsScreen, { data: { firm: "Kestrel", you: "Paul Mwangi", canEdit: true, showsHours: true, clients: [{ ...client, projects: [{ ...project, tasks: ["Check invoices"] }] }], teams, teamLists: teams, assignable: { teams: [], members: [] } }, selected: "p1" }));
    expect(html).toContain("How Daylens spots it");
    expect(html).toContain("Timesheet tasks");
    expect(html).toContain("Check invoices");
    expect(html).toContain("Lakeside Breweries · LKB-24");
  });
});

describe("Approvals on a phone", () => {
  it("lists each project with its days and client, the days with nothing entered, then the total", () => {
    const project = (name: string, clientName: string) => ({ name, clientName });
    const review = {
      days: ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"],
      rows: [
        { projectId: "p1", project: project("Firm admin", "Kestrel & Vale (internal)"), hours: [5, 0, 0, 0, 0], total: 5, descriptions: [] },
        { projectId: "p2", project: project("Stock count", "Lakeside Breweries"), hours: [0, 0, 2, 1.75, 0], total: 3.75, descriptions: ["Counted the cellar", "Matched the ledger"] },
      ],
      claimed: [5, 0, 2, 1.75, 0],
    };
    const rows = [...render(WeekList, { review }).matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((m) => text(m[1]!).trim());
    expect(rows).toEqual([
      "Firm admin Monday · Kestrel &amp; Vale (internal) 5.00 h",
      "Stock count Wednesday to Thursday · Lakeside Breweries Counted the cellar · Matched the ledger 3.75 h",
      "Nothing entered Tuesday, Friday 0.00 h",
      "Total 8.75 h",
    ]);
  });

  it("joins only days that follow one another on the calendar", () => {
    const list = (days: string[]) => {
      const rows = [{ projectId: "p1", project: { name: "Stock count", clientName: "Lakeside Breweries" }, hours: days.map(() => 1), total: days.length, descriptions: [] }];
      return text(render(WeekList, { review: { days, rows, claimed: days.map(() => 1) } }));
    };
    expect(list(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-27"])).toContain("Monday to Friday, Sunday ·");
    expect(list(["2026-12-21", "2026-12-23", "2026-12-25"])).toContain("Monday, Wednesday, Friday ·");
  });

  it("gives each person in the queue their status apart from their hours, and calls nobody late, so a phone can show them alone", () => {
    const person = (memberId: string, status: string, late: boolean) => ({
      memberId, name: memberId, teams: [], status, late, hours: 30, billableHours: 0, sheet: { id: memberId, version: 1, submittedAt: null },
    });
    const queue = { people: [person("Aline Keza", "submitted", false), person("Eric Mugabo", "draft", true)], due: Date.UTC(2026, 11, 28, 15), waitingElsewhere: [] };
    const week = { kind: "week", from: "2026-12-21", to: "2026-12-27", label: "", current: true, earlier: "2026-12-14", later: null };
    const html = render(TimesheetsScreen, { queue, review: null, problem: null, tab: "all", week, timeZone: "UTC", teams: [], odoo: false });
    const smalls = [...html.matchAll(/<small><span class="approval-hours">.*?<\/small>/g)].map((m) => m[0]);
    expect(smalls).toEqual([
      '<small><span class="approval-hours">30.00 h</span></small>',
      '<small><span class="approval-hours">30.00 h</span><span>Draft</span></small>',
    ]);
  });
});
