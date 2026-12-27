import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AttendanceScreen } from "@/app/(admin)/attendance/AttendanceScreen";
import { DirectoryScreen } from "@/app/(admin)/directory/DirectoryScreen";
import { ReportsScreen } from "@/app/(admin)/reports/ReportsScreen";
import { AuditTab } from "@/app/(admin)/settings/AuditTab";
import { MembersTab, OdooTab, PolicyTab } from "@/app/(admin)/settings/SettingsScreen";
import { TimesheetsScreen } from "@/app/(admin)/timesheets/TimesheetsScreen";
import { WeekEditor } from "@/app/my-week/WeekEditor";
import { ExportButtons } from "@/app/ui/ExportButtons";

vi.mock("next/navigation", () => ({ usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));

// The fixtures carry only what each screen reads, so they are cast to its props.
const render = (component: FunctionComponent<never>, props: unknown) => renderToStaticMarkup(createElement(component as FunctionComponent<object>, props as object));
const week = { from: "2026-12-21", to: "2026-12-27", label: "21–27 December" };

it("titles the timesheet queue Approvals and labels the grid by client and project, ending on what Daylens recorded", () => {
  const person = {
    memberId: "m1", name: "Alice Uwase", teams: ["Audit"], sheet: { id: "t1", version: 1, submittedAt: null }, status: "submitted",
    late: false, hours: 2, billableHours: 2, trackedSeconds: 7200, unattributedSeconds: 0,
  };
  const review = {
    id: "t1", version: 1, status: "submitted", weekStart: "2026-12-21", member: { id: "m1", name: "Alice Uwase", teams: ["Audit"] },
    submittedAt: null, approved: null, note: null, lastReview: null, days: ["2026-12-21"],
    rows: [{ projectId: "p1", project: { name: "Year-end audit", clientName: "Fern Books", clientId: "c1" }, hours: [2], descriptions: [], total: 2 }],
    claimed: [2], tracked: [2],
  };
  const html = render(TimesheetsScreen, {
    queue: { people: [person], waitingElsewhere: [], due: Date.parse("2026-12-25T16:00:00Z") },
    review, problem: null, tab: "all", week, timeZone: "Africa/Kigali", teams: null, odoo: false,
  });
  expect(html).toContain(">Approvals<");
  expect(html).toContain("Up next");
  expect(html).toContain("Client and project");
  expect(html).toContain("Recorded by Daylens");
  expect(html).toContain("Approve week");
  expect(html).toContain("due Friday 25 December, 6 PM");
});

it("exports from one Export button that discloses a plain list of formats, not a menu", () => {
  const html = render(ExportButtons, { table: "timesheets", params: {} });
  expect(html).toMatch(/aria-expanded="false" aria-controls="[^"]+">.*Export<\/button>/);
  expect(html).toMatch(/<ul id="[^"]+" class="popover export-menu" hidden="">/);
  expect(html).not.toMatch(/role="menu/);
});

it("explains the attendance shades in the legend and says plainly when a team has no one", () => {
  const html = render(AttendanceScreen, {
    data: { days: [], people: [{ memberId: "m1", name: "Alice Uwase", title: null, cells: [], daysWorked: 0, leaveDays: 0, canLeave: true }], flags: [], leave: [], leaveTypes: ["Annual leave"], showsHours: true },
    month: "December", sub: "", controls: null, filters: null, today: "2026-12-21",
  });
  expect(html).toContain("Worked, darker is longer");
  expect(html).toContain("No activity");
  expect(html).toContain("No leave in December.");
  const empty = render(AttendanceScreen, {
    data: { days: [], people: [], flags: [], leave: [], leaveTypes: [] }, month: "December", sub: "", controls: null, filters: null, today: "2026-12-21",
  });
  expect(empty).toContain("No one is in this team yet.");
});

it("names the person in the directory drawer instead of he or she", () => {
  const html = render(DirectoryScreen, {
    sample: false,
    data: {
      orgName: "Kivu Advisory", canManage: true, teams: [{ id: "a", name: "Audit" }], approvers: [],
      clients: [{ id: "c1", name: "Fern Books" }], firmClients: [{ id: "c1", code: "FERN", billable: true }],
      people: [{
        id: "m1", name: "Alice Uwase", email: "alice@example.com", role: "Employee", teams: ["Audit"], teamIds: ["a"],
        editable: true, approver: null, approverId: null, clients: [{ id: "c1", name: "Fern Books" }],
      }],
    },
  });
  expect(html).toContain("1 person · 1 client");
  expect(html).toContain("Approves Alice’s timesheets");
  expect(html).toContain("Alice’s clients");
  expect(html).toContain("var(--ent-tint-1)");
  expect(html).not.toMatch(/\b(her|his) (timesheets|clients)\b/);
});

it("tints a client the same in a team's directory as everywhere else in the firm", () => {
  const fern = { id: "c2", name: "Fern Books" };
  const html = render(DirectoryScreen, {
    sample: false,
    data: {
      orgName: "Kivu Advisory", canManage: true, teams: [], approvers: [], clients: [fern],
      firmClients: [{ id: "c1", code: "ASH", billable: true }, { id: "c2", code: "FERN", billable: true }],
      people: [{ id: "m1", name: "Alice Uwase", email: "alice@example.com", role: "Employee", teams: [], teamIds: [], editable: true, approver: null, approverId: null, clients: [fern] }],
    },
  });
  expect(html).toContain("var(--ent-tint-2)");
  expect(html).not.toContain("var(--ent-tint-1)");
});

it("labels the report stats against last week and calls time without a client No client", () => {
  const totals = { seconds: 36000, billableSeconds: 18000, approved: 1, unattributedSeconds: 3600 };
  const html = render(ReportsScreen, {
    now: "2026-12-23", initialAsk: false, canExport: true,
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
  expect(html).toContain("Last week 1<");
  expect(html).toContain("Who set the client");
  expect(html).toContain("This week");
  expect(html).toContain(">Export<");
});

it("groups the policy and saves it with one word", () => {
  const html = render(PolicyTab, {
    data: {
      canEdit: true, retention: { activityMonths: 13, timesheetYears: 7 },
      policy: { timeZone: "Africa/Kigali", coreStart: 480, coreEnd: 1020, workingDays: [1, 2, 3, 4, 5], leaveTypes: ["Annual leave"], deadlineDay: 5, deadlineTime: 1020 },
    },
  });
  for (const heading of ["Working time", "Timesheets", "Keeping data", "Leave types"]) expect(html).toContain(`>${heading}</h2>`);
  expect(html).toContain(">Save</button>");
  expect(html).not.toContain("Save policy");
  expect(html).toContain('aria-label="Saturday"');
});

it("leads Odoo with one line on what it does and lists members with a status dot", () => {
  const odoo = render(OdooTab, { odoo: null, canEdit: true });
  expect(odoo).toContain("Approved weeks go to Odoo as timesheet lines");
  expect(odoo).toContain("The Odoo user Daylens writes as.<");
  const html = render(MembersTab, {
    data: {
      canEdit: true, selfId: "m0", teams: [{ id: "a", name: "Audit" }],
      members: [{ id: "m1", name: "Alice Uwase", email: "alice@example.com", role: "employee", teamIds: ["a"], active: true }],
    },
  });
  expect(html).toContain('class="status approved"');
  expect(html).toContain('aria-label="Edit Alice Uwase"');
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
      tracked: ["21", "22", "23", "24", "25", "26", "27"].map((d) => ({ date: `2026-12-${d}`, seconds: d === "21" ? 3600 : 0, unassignedSeconds: 0 })),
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
