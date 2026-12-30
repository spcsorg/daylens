import readXlsxFile from "read-excel-file/node";
import { expect, it, vi } from "vitest";
import { GET } from "@/app/export/[table]/route";
import { AccessError } from "@/lib/data/access";
import { Hours, timesheetExportRows, timesheetProjectsTable, timesheetsTable } from "@/lib/tables";

const owner = vi.hoisted(() => ({ memberId: "admin" }));
vi.mock("@/lib/auth", () => ({ currentSession: async () => owner }));
vi.mock("@/lib/data", () => ({
  getMe: async () => {
    if (owner.memberId !== "admin") throw new AccessError("Admins only");
    return { org: { timeZone: "Africa/Kigali" } };
  },
  getTimesheetExport: async () => ({
    queue: {
      people: ["approved", "draft", "missing", "rejected", "submitted"].map(status => ({
        memberId: status, name: status, status, teams: [], sheet: null, trackedSeconds: 0, hours: 0, billableHours: 0, unattributedSeconds: 0,
      })),
    },
    lines: [
      { memberId: "approved", date: "2026-12-14", projectId: "p1", client: "Lakeside Bakery", project: "Annual audit", hours: 6.5, billable: true, description: "Stock count, main branch" },
      { memberId: "approved", date: "2026-12-15", projectId: "p2", client: "Lakeside Bakery", project: "VAT return", hours: 1.25, billable: true, description: "=SUM(A1)" },
      { memberId: "approved", date: "2026-12-19", projectId: "p1", client: "Lakeside Bakery", project: "Annual audit", hours: 2, billable: true, description: "" },
      { memberId: "submitted", date: "2026-12-16", projectId: "p3", client: "Kivu Ridge (internal)", project: "Training", hours: 3, billable: false, description: "IFRS 18 course" },
    ],
  }),
  logExport: async () => {},
}));

const request = (filter: string, format = "csv") => GET(new Request(`https://example.test/export/timesheets?format=${format}${filter}`), {
  params: Promise.resolve({ table: "timesheets" }),
});
async function csv(filter: string) {
  const res = await request(filter);
  expect(res.status).toBe(200);
  return { name: res.headers.get("content-disposition"), rows: (await res.text()).replace(/^\uFEFF/, "").trim().split("\r\n") };
}
async function names(filter: string) {
  return (await csv(`${filter}&sheet=summary`)).rows.slice(1).map(row => row.split(",")[0]);
}

it("exports the mixed approvals queue in review order without changing filtered or default exports", async () => {
  expect(await names("&tab=all")).toEqual(["submitted", "rejected", "approved", "draft", "missing"]);
  expect(await names("&tab=missing")).toEqual(["draft", "missing"]);
  expect(await names("")).toEqual(["submitted"]);
});

const approved = {
  memberId: "a1111111", name: "Vélo, Léa", teams: ["Audit"], status: "approved" as const, late: false,
  sheet: { id: "s1", version: 1, submittedAt: Date.parse("2031-12-29T08:00:00Z") },
  hours: 16, billableHours: 16, trackedSeconds: 57600, unattributedSeconds: 0,
};

it("rounds 23 billable hours out of 40 from 57.5% to 58%", () => {
  const summary = timesheetsTable([{ ...approved, hours: 40, billableHours: 23 }], "22 – 28 December", "Africa/Kigali");
  expect(summary.rows[0]![4]).toBe(58);
});

it("keeps namesakes and identically named projects distinct when grouping the CSV by person and project", async () => {
  const data = await import("@/lib/data");
  const people = [approved, { ...approved, memberId: "b2222222", sheet: { ...approved.sheet, id: "s2" } }];
  const lines = people.flatMap(({ memberId }) => [
    { memberId, date: "2031-12-22", projectId: "p1", projectCode: "EAST", client: "Birch", project: "Audit", hours: 8, billable: true, description: "=1" },
    { memberId, date: "2031-12-23", projectId: "p2", projectCode: "WEST", client: "Birch", project: "Audit", hours: 8, billable: true, description: "" },
  ]);
  const week = { queue: { people, waitingElsewhere: [], due: 0 }, lines };
  vi.spyOn(data, "getTimesheetExport").mockResolvedValueOnce(week).mockResolvedValueOnce(week);
  const summary = await csv("&tab=approved&sheet=summary");
  const detail = await csv("&tab=approved");
  expect(summary.rows.slice(1)).toEqual(people.map(({ memberId }) =>
    `"Vélo, Léa (${memberId})",Audit,16.00,16.00,100,"Mon 29 Dec, 10:00 AM",,Approved`));
  expect(detail.rows.slice(1)).toEqual(people.flatMap(({ memberId }) => [
    `"Vélo, Léa (${memberId})",2031-12-22,Birch,EAST · Audit,8.00,Yes,'=1,Approved`,
    `"Vélo, Léa (${memberId})",2031-12-23,Birch,WEST · Audit,8.00,Yes,,Approved`,
  ]));
});

it("keeps PDF project totals separate even when one project is named like another's export label", () => {
  const line = { memberId: approved.memberId, date: "2031-12-22", client: "Birch", project: "Audit", hours: 4, billable: true, description: "" };
  const east = { ...line, projectId: "p1", projectCode: "EAST" };
  const { rows, lines } = timesheetExportRows([approved], [
    east, { ...east, date: "2031-12-23" },
    { ...line, projectId: "p2", projectCode: "WEST" },
    { ...line, projectId: "p3", projectCode: "OLD", project: "EAST · Audit" },
  ]);
  const totals = timesheetProjectsTable(rows, lines, "22 – 28 December");
  expect(totals.rows.map(r => [r[2], r[4]])).toEqual([
    ["EAST · Audit", new Hours(8)], ["OLD · EAST · Audit", new Hours(4)], ["WEST · Audit", new Hours(4)],
  ]);
});

it("dates each sent week, so a file read later still says which day it was sent", async () => {
  const data = await import("@/lib/data");
  const people = [{ memberId: "sent", name: "sent", status: "approved", teams: [], sheet: { id: "s1", version: 1, submittedAt: Date.parse("2026-12-21T14:31:00Z") }, trackedSeconds: 0, hours: 0, billableHours: 0, unattributedSeconds: 0 }];
  vi.spyOn(data, "getTimesheetExport").mockResolvedValueOnce({ queue: { people }, lines: [] } as never);
  const rows = (await (await request("&tab=all&sheet=summary")).text()).trim().split("\r\n");
  expect(rows[1]).toContain(',"Mon 21 Dec, 4:31 PM",');
});

it("exports one CSV row per day and project of each sent timesheet, in the queue's order", async () => {
  const all = await csv("&tab=all");
  expect(all.name).toMatch(/-all-lines\.csv"$/);
  expect(all.rows).toEqual([
    "Person,Date,Client,Project,Hours,Billable,Description,Status",
    "submitted,2026-12-16,Kivu Ridge (internal),Training,3.00,No,IFRS 18 course,Submitted",
    "approved,2026-12-14,Lakeside Bakery,Annual audit,6.50,Yes,\"Stock count, main branch\",Approved",
    "approved,2026-12-15,Lakeside Bakery,VAT return,1.25,Yes,'=SUM(A1),Approved",
    "approved,2026-12-19,Lakeside Bakery,Annual audit,2.00,Yes,,Approved",
  ]);
  expect((await csv("&tab=missing")).rows).toEqual(["Person,Date,Client,Project,Hours,Billable,Description,Status"]);
});

it("puts the summary and the lines on their own sheets in Excel", async () => {
  const res = await request("&tab=approved&date=2026-12-16", "xlsx");
  const sheets = await readXlsxFile(Buffer.from(await res.arrayBuffer()));
  expect(sheets.map(s => s.sheet)).toEqual(["Summary", "Lines"]);
  expect(sheets[0]!.data.map(r => r[0])).toEqual(["Person", "approved"]);
  expect(sheets[1]!.data.slice(1).map(r => [r[0], r[3], r[4]])).toEqual([["approved", "Annual audit", 6.5], ["approved", "VAT return", 1.25], ["approved", "Annual audit", 2]]);
});

it("sends a private PDF download for the selected approval status, with hours by client and project on their own page", async () => {
  const pages = async (filter: string) => {
    const response = await request(filter, "pdf");
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const pdf = Buffer.from(await response.arrayBuffer()).toString("latin1");
    expect(pdf.slice(0, 5)).toBe("%PDF-");
    return { name: response.headers.get("content-disposition"), count: pdf.match(/\/Type \/Page\b/g)?.length };
  };
  expect(await pages("&tab=approved")).toEqual({ name: expect.stringMatching(/-approved\.pdf"$/), count: 2 });
  expect((await pages("&tab=missing")).count).toBe(1);
});

it("adds up each person's hours by client and project for the PDF, saying whose week is still waiting", async () => {
  const { queue, lines } = await (await import("@/lib/data")).getTimesheetExport({ memberId: "admin" }, { weekStart: "2026-12-14" });
  expect(timesheetProjectsTable(queue.people as never, lines, "14–20 December").rows).toEqual([
    ["approved", "Lakeside Bakery", "Annual audit", "Yes", new Hours(8.5), "Approved"],
    ["approved", "Lakeside Bakery", "VAT return", "Yes", new Hours(1.25), "Approved"],
    ["submitted", "Kivu Ridge (internal)", "Training", "No", new Hours(3), "Submitted"],
  ]);
});

it("does not give assigned approvers a whole-firm export", async () => {
  owner.memberId = "approver";
  try {
    expect((await request("&tab=all")).status).toBe(403);
    expect((await request("&tab=all", "pdf")).status).toBe(403);
  } finally {
    owner.memberId = "admin";
  }
});

it("keeps separate tasks on the same project distinct in exports and PDF totals", () => {
  const line = { memberId: approved.memberId, date: "2031-12-22", client: "Birch", projectId: "p1", projectCode: "EAST", hours: 1, billable: true, description: "" };
  const entries = [
    { ...line, taskId: "post", project: "Books · Invoices" },
    { ...line, taskId: "review", project: "Books · Review", hours: 2 },
  ];
  const { rows, lines } = timesheetExportRows([approved], entries);
  expect(lines.map(l => l.project)).toEqual(entries.map(l => l.project));
  expect(timesheetProjectsTable(rows, lines, "22 – 28 December").rows.map(r => [r[2], r[4]])).toEqual([
    ["Books · Invoices", new Hours(1)], ["Books · Review", new Hours(2)],
  ]);
});
