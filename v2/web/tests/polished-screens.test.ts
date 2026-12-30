import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AttendanceScreen } from "@/app/(admin)/attendance/AttendanceScreen";
import { DirectoryScreen, PersonDetails } from "@/app/(admin)/directory/DirectoryScreen";
import { IntelligenceScreen } from "@/app/(admin)/intelligence/IntelligenceScreen";
import { ReportsScreen } from "@/app/(admin)/reports/ReportsScreen";
import { AuditTab } from "@/app/(admin)/settings/AuditTab";
import { MembersTab, OdooTab, PolicyTab } from "@/app/(admin)/settings/SettingsScreen";
import LoadingTeam from "@/app/(admin)/team/loading";
import { TimesheetsScreen } from "@/app/(admin)/timesheets/TimesheetsScreen";
import LoadingTotals from "@/app/(admin)/totals/loading";
import LoadingIntro from "@/app/how-it-works/loading";
import LoadingWeek from "@/app/my-week/loading";
import { WeekEditor } from "@/app/my-week/WeekEditor";
import LoadingAuthorize from "@/app/oauth/authorize/loading";
import LoadingSignIn from "@/app/sign-in/loading";
import LoadingStart from "@/app/start/loading";
import { ExportButtons } from "@/app/ui/ExportButtons";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));

// The fixtures carry only what each screen reads, so they are cast to its props.
const render = (component: FunctionComponent<never>, props: unknown) => renderToStaticMarkup(createElement(component as FunctionComponent<object>, props as object));
const week = { from: "2026-12-21", to: "2026-12-27", label: "21–27 December" };

it("shows progress while opening a firm page or getting signed in", () => {
  for (const Loading of [LoadingTeam, LoadingTotals, LoadingIntro, LoadingWeek, LoadingAuthorize, LoadingSignIn, LoadingStart]) {
    expect(render(Loading, {})).toContain("Loading…");
  }
});

it("titles the timesheet queue Approvals and labels the grid by client and project, ending on what Daylens recorded", () => {
  const person = {
    memberId: "m1", name: "Alice Uwase", teams: ["Accounting"], sheet: { id: "t1", version: 1, submittedAt: null }, status: "submitted",
    late: false, hours: 2, billableHours: 2, trackedSeconds: 3654, unattributedSeconds: 0,
  };
  const review = {
    id: "t1", version: 1, status: "submitted", weekStart: "2026-12-21", member: { id: "m1", name: "Alice Uwase", teams: ["Accounting"] },
    submittedAt: null, approved: null, note: null, lastReview: null, days: ["2026-12-21"],
    rows: [{ projectId: "p1", project: { name: "Year-end audit", clientName: "Fern Books", clientId: "c1" }, hours: [2], descriptions: [], total: 2 }],
    claimed: [2], tracked: [1.015], trackedSeconds: [3654],
  };
  const html = render(TimesheetsScreen, {
    queue: { people: [person], waitingElsewhere: [], due: Date.parse("2026-12-25T16:00:00Z") },
    review, problem: null, tab: "all", week, timeZone: "Africa/Kigali", teams: null, odoo: false,
  });
  expect(html).toContain(">Approvals<");
  expect(html).toContain("Up next");
  expect(html).toContain("Client and project");
  expect(html).toContain("Recorded by Daylens");
  expect(html).toContain("2.00 h billable on the timesheet");
  expect(html).toContain("1.02 h recorded");
  expect(html).toContain("<td>1.02 h</td><td>1.02 h</td>");
  expect(html).toContain("Approve week");
  expect(html).toContain("Week of 21 December<");
  expect(html).not.toMatch(/\b(due|late)\b/i);
});

it("exports from one Export button that discloses a plain list of formats, not a menu", () => {
  const html = render(ExportButtons, { table: "timesheets", params: {} });
  expect(html).toMatch(/aria-expanded="false" aria-controls="[^"]+">.*Export<\/button>/);
  expect(html).toMatch(/<ul id="[^"]+" class="popover export-menu" hidden="">/);
  expect(html).not.toMatch(/role="menu/);
});

it("explains the attendance shades in the legend and says plainly when a team has no one", () => {
  const html = render(AttendanceScreen, {
    data: { days: [], people: [{ memberId: "m1", name: "Alice Uwase", title: null, cells: [], daysWorked: 0, leaveDays: 0, canLeave: true }], leave: [], leaveTypes: ["Annual leave"], showsHours: true },
    month: "December", sub: "", controls: null, filters: null, today: "2026-12-21",
  });
  expect(html).toContain("Worked, darker is longer");
  for (const gone of ["No activity", "add up"]) expect(html).not.toContain(gone);
  expect(html).toContain("No leave in December.");
  const empty = render(AttendanceScreen, {
    data: { days: [], people: [], leave: [], leaveTypes: [] }, month: "December", sub: "", controls: null, filters: null, today: "2026-12-21",
  });
  expect(empty).toContain("No one is in this team yet.");
});

it("names the person in the directory drawer instead of he or she", () => {
  const person = {
    id: "m1", name: "Alice Uwase", email: "alice@example.com", role: "staff", roleName: "Staff", weeksTo: "Clara Nshuti", teams: ["Accounting"], teamIds: ["a"],
    editable: true, approver: null, approverId: null, clients: [{ id: "c1", name: "Fern Books" }],
  };
  const data = {
    orgName: "Kivu Advisory", canManage: true, givesRoles: true, teams: [{ id: "a", name: "Accounting" }], approvers: [],
    clients: [{ id: "c1", name: "Fern Books" }], firmClients: [{ id: "c1", code: "FERN", billable: true }], people: [person],
  };
  const list = render(DirectoryScreen, { sample: false, data });
  expect(list).toContain("1 person · 1 client");
  expect(list).toContain("<td>Staff</td><td>Clara Nshuti</td>");
  // Nothing opens beside the list until someone is picked.
  expect(list).not.toContain("Alice’s clients");
  const html = render(PersonDetails, { person, data, onClose() {} });
  expect(html).toContain("Records time and sends a week");
  expect(render(PersonDetails, { person, data: { ...data, givesRoles: false }, onClose() {} })).not.toContain("Records time and sends a week");
  expect(html).toContain("Approves Alice’s timesheets");
  expect(html).toContain("Alice’s clients");
  expect(html).toContain("var(--ent-tint-1)");
  expect(html).not.toMatch(/\b(her|his) (timesheets|clients)\b/);
});

it("tints a client the same in a team's directory as everywhere else in the firm", () => {
  const fern = { id: "c2", name: "Fern Books" };
  const person = { id: "m1", name: "Alice Uwase", email: "alice@example.com", role: "staff", roleName: "Staff", weeksTo: null, teams: [], teamIds: [], editable: true, approver: null, approverId: null, clients: [fern] };
  const html = render(PersonDetails, {
    person, onClose() {},
    data: {
      orgName: "Kivu Advisory", canManage: true, givesRoles: true, teams: [], approvers: [], clients: [fern],
      firmClients: [{ id: "c1", code: "ASH", billable: true }, { id: "c2", code: "FERN", billable: true }],
      people: [person],
    },
  });
  expect(html).toContain("var(--ent-tint-2)");
  expect(html).not.toContain("var(--ent-tint-1)");
});

it("labels the report stats against last week and calls time without a client No client", () => {
  const totals = { seconds: 36000, billableSeconds: 18000, approved: 1, unattributedSeconds: 3600 };
  const html = render(ReportsScreen, {
    now: "2026-12-23", canExport: true,
    data: {
      orgName: "Kivu Advisory", weekStart: "2026-12-21", previousWeekStart: "2026-12-14", previousThrough: "2026-12-16",
      current: totals, previous: { ...totals, seconds: 7200 }, teams: [], clientOptions: [], people: [],
      clients: [{ id: null, name: "No client", internal: false, seconds: 3600, previousSeconds: 0, projects: [], contributors: [] }],
      attribution: { autoSeconds: 0, correctedSeconds: 0, unattributedSeconds: 0, inferredSeconds: 0, people: [] },
    },
  });
  expect(html).toContain("No client");
  expect(html).not.toContain("Unattributed");
  expect(html).toContain("Same point last week 2.00 h");
  expect(html).toContain("Billable share of recorded time</h2><strong>50<small>%");
  expect(html).toContain("Last week 1<");
  expect(html).toContain("Who set the client");
  expect(html).toContain("This week");
  expect(html).toContain(">Export<");
});

it("keeps an approved week visible without claiming a billable percentage when nothing was recorded", () => {
  const empty = { seconds: 0, billableSeconds: 0, approved: 0, unattributedSeconds: 0 };
  const html = render(ReportsScreen, {
    now: week.from,
    data: {
      weekStart: week.from, previousWeekStart: "2026-12-14", previousThrough: "2026-12-14",
      current: { ...empty, approved: 1 }, previous: empty, teams: [], clientOptions: [], clients: [],
      people: [{ id: "m1", name: "Alex Hill", seconds: 0, previousSeconds: 0, billableSeconds: 0, approved: true }],
      attribution: { autoSeconds: 0, correctedSeconds: 0, unattributedSeconds: 0, inferredSeconds: 0, people: [] },
    },
  });
  expect(html).toContain("Billable share of recorded time</h2><strong>–</strong>");
  expect(html).toContain("Weeks approved</h2><strong>1<small>of 1");
  expect(html).toContain("<td>0.00 h</td><td>–</td>");
});

it("groups the policy and saves it with one word", () => {
  const html = render(PolicyTab, {
    data: {
      canEdit: true, retention: { activityMonths: 13, timesheetYears: 7 },
      policy: { timeZone: "Africa/Kigali", coreStart: 480, coreEnd: 1020, workingDays: [1, 2, 3, 4, 5], leaveTypes: ["Annual leave"], deadlineDay: 5, deadlineTime: 1020 },
    },
  });
  for (const heading of ["Days", "Keeping data", "Leave types"]) expect(html).toContain(`>${heading}</h2>`);
  expect(html).not.toMatch(/core hours|\bdue\b/i);
  expect(html).toContain(">Save</button>");
  expect(html).not.toContain("Save policy");
  expect(html).toContain('aria-label="Saturday"');
});

it("leads Odoo with one line on what it does and lists members with a status dot", () => {
  const odoo = render(OdooTab, { odoo: null, canEdit: true });
  expect(odoo).toContain("Approved weeks go to the matching project and task in Odoo");
  expect(odoo).not.toContain("Import orders");
  const connected = { url: "https://orders.example", database: "orders", login: "owner@orders.example" };
  expect(render(OdooTab, { odoo: connected, canEdit: false })).not.toContain("Import orders");
  expect(render(OdooTab, { odoo: connected, canEdit: true })).toContain("Import orders");
  expect(odoo).toContain("The Odoo user Daylens writes as.<");
  const html = render(MembersTab, {
    data: {
      canEdit: true, selfId: "m0", teams: [{ id: "a", name: "Accounting" }],
      members: [{ id: "m1", name: "Alice Uwase", email: "alice@example.com", role: "employee", teamIds: ["a"], active: true }],
    },
  });
  expect(html).toContain('class="status approved"');
  expect(html).toContain('aria-label="Edit Alice Uwase"');
});

const reported = {
  orgName: "Kivu Advisory", weekStart: "2026-12-14", previousWeekStart: "2026-12-07", previousThrough: "2026-12-13",
  current: { seconds: 36000, billableSeconds: 18000, approved: 0, unattributedSeconds: 0 }, previous: { seconds: 0, billableSeconds: 0, approved: 0, unattributedSeconds: 0 },
  teams: [{ id: "a", name: "Accounting" }], clientOptions: [], people: [], clients: [],
  attribution: { autoSeconds: 0, correctedSeconds: 0, unattributedSeconds: 0, inferredSeconds: 0, people: [] },
};

it("opens Intelligence from Reports with one labelled icon that carries the week and filters", () => {
  const html = render(ReportsScreen, { now: "2026-12-23", data: reported, team: "a", client: "c1" });
  expect(html).toMatch(/<a class="icon-btn outline" aria-label="Ask Intelligence"[^>]*href="\/intelligence\?date=2026-12-14&amp;team=a&amp;client=c1"/);
  expect(html).not.toContain("Ask Daylens");
});

it("gives Intelligence its own page: the week and filters it answers from, and the first questions to ask", () => {
  const html = render(IntelligenceScreen, { now: "2026-12-23", data: reported, team: "a" });
  expect(html).toContain('<h1 class="title">Intelligence</h1>');
  expect(html).toContain("14 – 20 December · Accounting");
  expect(html).toContain("Who recorded the most hours?");
  expect(html).toContain('action="/intelligence"');
  expect(html).not.toContain("Ask Daylens");
});

it("says nothing changed when the audit month is empty", () => {
  expect(render(AuditTab, { view: { rows: [], total: 0 }, month: "December" })).toBe('<p class="empty">Nothing changed in December.</p>');
});

it("shows the firm's working days and any day with time, one quiet button for the rest, and the summary below the editor", () => {
  const html = render(WeekEditor, {
    current: "2026-12-21", summary: createElement("section", { id: "summary-under-test" }),
    week: {
      name: "Alice Uwase", orgName: "Kivu Advisory", role: "employee", timeZone: "Africa/Kigali", weekStart: "2026-12-21",
      due: Date.parse("2026-12-25T15:00:00Z"), late: false, id: null, version: 0, status: "draft", reviewNote: null, projects: [],
      workingDays: [1, 2, 3, 4, 6],
      tracked: ["21", "22", "23", "24", "25", "26", "27"].map((d) => ({ date: `2026-12-${d}`, seconds: d === "21" ? 3600 : 0, unassignedSeconds: 0, projects: [] })),
      lines: [],
    },
  });
  expect(html).toContain("Nothing yet");
  expect(html).toContain("1.00 h recorded");
  expect(html).toMatch(/<div class="week-empty"><h2 class="grow">Saturday/);
  expect(html).not.toMatch(/class="week-empty"[^>]*aria-label/);
  expect(html).not.toContain("Friday 25 December</h2>");
  expect(html).not.toContain("Sunday");
  expect(html).toContain(">Add another day</button>");
  expect(html.indexOf("</form>")).toBeLessThan(html.indexOf("summary-under-test"));
  expect(html).not.toContain("Enter hours in quarter-hour steps");
});

describe("My week with nothing in it", () => {
  const project = { id: "p1", name: "Year-end audit", code: "LKB-24", clientId: "c1", clientName: "Lakeside Breweries", billable: true, dates: ["2026-12-21", "2026-12-22"] };
  const line = { date: "2026-12-21", projectId: "p1", hours: 2, description: "Stock count" };
  const week = (changes: object) => render(WeekEditor, {
    current: "2026-12-21", summary: createElement("p", { className: "digest" }, "You haven’t recorded any work this week yet."),
    week: {
      name: "Alice Uwase", orgName: "Kivu Advisory", role: "owner", timeZone: "Africa/Kigali", weekStart: "2026-12-21",
      due: Date.parse("2026-12-25T15:00:00Z"), late: false, id: null, version: 0, status: "draft", reviewNote: null, projects: [], workingDays: [1, 2, 3, 4, 5],
      tracked: ["21", "22", "23", "24", "25", "26", "27"].map((d) => ({ date: `2026-12-${d}`, seconds: 0, unassignedSeconds: 0, projects: [] })), lines: [], ...changes,
    },
  });

  it("says so once and offers nothing to submit, save or fill in when no project is assigned", () => {
    const html = week({});
    expect(html.match(/haven’t recorded any work/g)).toHaveLength(1);
    for (const words of ["Nothing yet", "0.00 h", "Submit week", "Save draft", "Add another day", "Due "]) expect(html).not.toContain(words);
    expect(html).toContain("No projects are assigned to you this week.");
  });

  it("says what was recorded for a project but isn't entered, until it is", () => {
    const small = { ...project, id: "p2", name: "Tax return", clientName: "Hollin Works" };
    const tracked = [{ date: "2026-12-21", seconds: 4530, unassignedSeconds: 0, projects: [{ projectId: "p1", seconds: 4140 }, { projectId: "p2", seconds: 360 }, { projectId: "gone", seconds: 900 }] }];
    expect(week({ projects: [project, small], tracked, lines: [line] })).toContain("Not entered: 0.10 h for Hollin Works · Tax return<");
    expect(week({ projects: [project, small], tracked, lines: [line, { ...line, projectId: "p2", hours: 0.25 }] })).not.toContain("Not entered");
    expect(week({ projects: [project, small], tracked, lines: [line], status: "submitted" })).not.toContain("Not entered");
    expect(week({ projects: [project, small], tracked: [{ ...tracked[0], projects: [{ projectId: "p2", seconds: 59 }] }], lines: [line] })).not.toContain("Not entered");
  });

  it("offers Add entry on the days a project covers, and Submit week only once there is an entry", () => {
    const empty = week({ projects: [project] });
    expect(empty.match(/Add entry/g)).toHaveLength(2);
    expect(empty).not.toContain("Nothing yet");
    expect(empty).not.toContain("Submit week");
    const filled = week({ projects: [project], lines: [line] });
    expect(filled).toContain("Submit week");
    expect(filled).toContain("2.00 h entered");
    expect(filled).not.toMatch(/\b(due|late)\b/i);
  });
});
