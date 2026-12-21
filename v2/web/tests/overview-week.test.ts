import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import OverviewPage from "@/app/(admin)/overview/page";

const week = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];

vi.mock("next/navigation", () => ({ usePathname: () => "/overview", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh() {} }) }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ memberId: "owner" }),
  loadMe: async () => ({
    member: { scope: null }, teams: [], clients: [], projects: [], waitingTimesheets: 0,
    org: { shortName: "Cedar Lane", timeZone: "Africa/Kigali", workingDays: [1, 2, 3, 4, 5], coreStart: 480, coreEnd: 1020 },
  }),
  today: async () => "2026-12-21",
}));
vi.mock("@/lib/data/digest", () => ({ getDigest: async () => ({}), digestRequest: () => ({}) }));
vi.mock("@/lib/data", () => ({
  getLateTimesheets: async () => ({ weekStart: "2026-12-14", count: 0 }),
  getOverview: async () => ({
    totalSeconds: 7 * 3600, previousTotalSeconds: 0, billableSeconds: 0, withProjectSeconds: 0, unattributedSeconds: 0, timesheetsNotIn: 0,
    people: 3, tracked: 2, activeCount: 0, active: [], coverage: null, byClient: [], byProject: [],
    byDay: week.map((date) => ({ date, seconds: date === "2026-12-19" ? 3 * 3600 : date === "2026-12-14" ? 4 * 3600 : 0, billableSeconds: 0 })),
  }),
}));

const render = async () => renderToStaticMarkup(await OverviewPage({ searchParams: Promise.resolve({ period: "week", date: "2026-12-14" }) }));

it("draws Saturday's hours in the week's By day bars, and leaves out an empty Sunday", async () => {
  const html = await render();
  const bars = [...html.matchAll(/<span class="v">(\d+\.\d{2}) h<\/span>.*?<span class="d">(\w+)<\/span>/g)].map((m) => `${m[2]} ${m[1]}`);
  expect(bars).toEqual(["Mon 4.00", "Tue 0.00", "Wed 0.00", "Thu 0.00", "Fri 0.00", "Sat 3.00"]);
});

it("writes the tracked-person average with two decimal places", async () => {
  expect(await render()).toContain("2 people tracked · 3.50 h each on average");
});
