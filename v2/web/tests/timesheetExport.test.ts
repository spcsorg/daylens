import { expect, it, vi } from "vitest";
import { GET } from "@/app/export/[table]/route";
import { AccessError } from "@/lib/data/access";

const owner = vi.hoisted(() => ({ memberId: "admin" }));
vi.mock("@/lib/auth", () => ({ currentSession: async () => owner }));
vi.mock("@/lib/data", () => ({
  getMe: async () => {
    if (owner.memberId !== "admin") throw new AccessError("Admins only");
    return { org: { timeZone: "Africa/Kigali" } };
  },
  getTimesheets: async () => ({
    people: ["approved", "draft", "missing", "rejected", "submitted"].map(status => ({
      name: status, status, teams: [], sheet: null, trackedSeconds: 0, hours: 0, billableHours: 0, unattributedSeconds: 0,
    })),
  }),
}));

const request = (filter: string, format = "csv") => GET(new Request(`https://example.test/export/timesheets?format=${format}${filter}`), {
  params: Promise.resolve({ table: "timesheets" }),
});
async function names(filter: string) {
  const res = await request(filter);
  expect(res.status).toBe(200);
  return (await res.text()).trim().split("\r\n").slice(1).map(row => row.split(",")[0]);
}

it("exports the mixed approvals queue in review order without changing filtered or default exports", async () => {
  expect(await names("&tab=all")).toEqual(["submitted", "rejected", "approved", "draft", "missing"]);
  expect(await names("&tab=missing")).toEqual(["draft", "missing"]);
  expect(await names("")).toEqual(["submitted"]);
});

it("dates each sent week, so a file read later still says which day it was sent", async () => {
  const data = await import("@/lib/data");
  const people = [{ name: "sent", status: "approved", teams: [], sheet: { id: "s1", version: 1, submittedAt: Date.parse("2026-12-21T14:31:00Z") }, trackedSeconds: 0, hours: 0, billableHours: 0, unattributedSeconds: 0 }];
  vi.spyOn(data, "getTimesheets").mockResolvedValueOnce({ people } as never);
  const rows = (await (await request("&tab=all")).text()).trim().split("\r\n");
  expect(rows[1]).toContain(',"Mon 21 Dec, 4:31 PM",');
});

it("sends a private PDF download for the selected approval status", async () => {
  const response = await request("&tab=approved", "pdf");
  expect(response.headers.get("content-type")).toBe("application/pdf");
  expect(response.headers.get("content-disposition")).toMatch(/-approved\.pdf"$/);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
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
