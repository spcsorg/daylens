import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import PersonPage from "@/app/(admin)/people/[id]/page";

const at = (date: string, hour: number) => Date.parse(`${date}T00:00:00+02:00`) + hour * 3_600_000;
const week = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
const worked = new Set(["2026-12-14", "2026-12-15", "2026-12-19"]);
const extra = vi.hoisted(() => ({ entries: [] as unknown[], days: {} as Record<string, number> }));

vi.mock("next/navigation", () => ({ usePathname: () => "/people/m1", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ memberId: "owner" }),
  loadMe: async () => ({ org: { timeZone: "Africa/Kigali", workingDays: [1, 2, 3, 4, 5], coreStart: 480, coreEnd: 1020 } }),
  today: async () => "2026-12-21",
}));
vi.mock("@/lib/data/summaries", () => ({ getPersonSummary: async () => ({}), summaryRequest: () => ({}) }));
vi.mock("@/lib/data", () => ({
  getPerson: async () => ({
    member: { id: "m1", name: "Esther Mukeshimana", title: "Associate", teams: ["Audit"] },
    projects: {},
    totals: { seconds: 3 * 3600, billableSeconds: 0, withProjectSeconds: 0, coverage: null, outsideCoreSeconds: 0, idleSeconds: 0 },
    byProject: [{ projectId: null, seconds: 3 * 3600 }],
    days: week.map((date) => ({ date, seconds: (worked.has(date) ? 3600 : 0) + (extra.days[date] ?? 0), topProjectId: null })),
    entries: [...[...worked].map((date) => ({ kind: "work", start: at(date, 9), end: at(date, 10), label: `Audit file on ${date}`, projectId: null })), ...extra.entries],
    firstSeen: null, lastSeen: null, apps: [], sites: [], documents: [], timesheet: null,
  }),
}));

const render = async () => renderToStaticMarkup(await PersonPage({ params: Promise.resolve({ id: "m1" }), searchParams: Promise.resolve({ range: "week", date: "2026-12-14" }) }));
const heads = (html: string) => [...html.matchAll(/class="week-day[^"]*">(\w+)<b>(\d+)<\/b>/g)].map((m) => `${m[1]} ${m[2]}`);

it("draws Saturday's work on a person's week, beside the working days, and leaves out an empty Sunday", async () => {
  const html = await render();
  expect(heads(html)).toEqual(["Mon 14", "Tue 15", "Wed 16", "Thu 17", "Fri 18", "Sat 19"]);
  expect(html).toContain("Audit file on 2026-12-19");
  expect(html).toContain("grid-template-columns:64px repeat(6, minmax(108px, 1fr))");
});

it("leaves out a Sunday whose only time is a Saturday block running past midnight, since the block draws on Saturday", async () => {
  extra.entries = [{ kind: "work", start: at("2026-12-19", 23), end: at("2026-12-20", 1), label: "Late filing", projectId: null }];
  extra.days = { "2026-12-20": 3600 };
  expect(heads(await render())).toEqual(["Mon 14", "Tue 15", "Wed 16", "Thu 17", "Fri 18", "Sat 19"]);
});
