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

const request = (filter: string) => GET(new Request("https://example.test/export/timesheets?format=csv" + filter), {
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

it("does not give assigned approvers a whole-firm export", async () => {
  owner.memberId = "approver";
  try {
    expect((await request("&tab=all")).status).toBe(403);
  } finally {
    owner.memberId = "admin";
  }
});
