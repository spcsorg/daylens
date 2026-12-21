import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import OverviewPage from "@/app/(admin)/overview/page";

vi.mock("next/navigation", () => ({ usePathname: () => "/overview", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh() {} }) }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ memberId: "owner" }),
  loadMe: async () => ({
    member: { scope: null }, teams: [], clients: [], projects: [], waitingTimesheets: 0,
    org: { shortName: "Cedar Lane", timeZone: "Africa/Kigali", workingDays: [1, 2, 3, 4, 5], coreStart: 480, coreEnd: 1020 },
  }),
  today: async () => "2026-12-21",
}));
vi.mock("@/lib/data", () => ({
  getOverview: async () => ({
    totalSeconds: 7 * 3600, billableSeconds: 0, withProjectSeconds: 0, unattributedSeconds: 0,
    people: 3, tracked: 2, logged: 2, activeCount: 0, active: [], coverage: null, byClient: [],
  }),
}));

const render = async () => renderToStaticMarkup(await OverviewPage({ searchParams: Promise.resolve({ period: "week", date: "2026-12-14" }) }));

it("averages the hours over the people tracked, with two decimal places", async () => {
  expect(await render()).toContain("3.50 h each");
});
