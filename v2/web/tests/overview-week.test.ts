import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import OverviewPage from "@/app/(admin)/overview/page";

vi.mock("next/navigation", () => ({ usePathname: () => "/overview", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh() {} }) }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ memberId: "owner" }),
  openPage: async () => ({
    member: { scope: null }, teams: [], clients: [], projects: [], waitingTimesheets: 0,
    org: { shortName: "Cedar Lane", timeZone: "Africa/Kigali", workingDays: [1, 2, 3, 4, 5], coreStart: 480, coreEnd: 1020 },
  }),
  today: async () => "2026-12-21",
}));
vi.mock("@/lib/data", () => ({
  getStarted: async () => ({ hours: true, total: 40, begun: [], left: [], steps: [] }),
  getOverview: async () => ({
    totalSeconds: 266 * 3600, billableSeconds: 0, withProjectSeconds: 0, unattributedSeconds: 0,
    people: 40, tracked: 38, logged: 30, byClient: [],
  }),
}));

const render = async (params: Record<string, string> = { period: "week", date: "2026-12-14" }) => renderToStaticMarkup(await OverviewPage({ searchParams: Promise.resolve(params) }));

it("says who logged the hours, and averages them over the people tracked, with two decimal places", async () => {
  const html = await render();
  expect(html).toContain("logged by 30 people");
  expect(html).toContain("38 people tracked · 7.00 h each");
});

it("opens on yesterday and says nothing of who is working now", async () => {
  const html = await render({ period: "day" });
  expect(html).toContain("20 December");
  expect(html).not.toContain("21 December");
  expect(html).not.toContain("Active now");
});
