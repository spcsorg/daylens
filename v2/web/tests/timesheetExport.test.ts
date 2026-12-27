import readXlsxFile from "read-excel-file/node";
import { expect, it, vi } from "vitest";
import { GET } from "@/app/export/[table]/route";
import { AccessError } from "@/lib/data/access";
import { Hours, timesheetProjectsTable } from "@/lib/tables";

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
