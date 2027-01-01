import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import PersonPage from "@/app/(admin)/people/[id]/page";

const at = (date: string, hour: number) => Date.parse(`${date}T00:00:00+02:00`) + hour * 3_600_000;
const week = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"];
const worked = new Set(["2026-12-14", "2026-12-15", "2026-12-19"]);
const extra = vi.hoisted(() => ({ entries: [] as unknown[], days: {} as Record<string, number>, timeZone: "Africa/Kigali", week: null as string[] | null, title: "Associate" }));

vi.mock("next/navigation", () => ({ usePathname: () => "/people/m1", useSearchParams: () => new URLSearchParams(), useRouter: () => ({}) }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ memberId: "owner" }),
  openPage: async () => ({ org: { timeZone: extra.timeZone, workingDays: [1, 2, 3, 4, 5], coreStart: 480, coreEnd: 1020 }, clients: [] }),
  today: async () => "2026-12-21",
}));
vi.mock("@/lib/data", () => ({
  getPerson: async () => ({
    member: { id: "m1", name: "Esther Mukeshimana", title: extra.title, teams: ["Accounting"] },
    projects: {},
    totals: { seconds: 3 * 3600, billableSeconds: 0, withProjectSeconds: 0, idleSeconds: 0 },
    byProject: [{ projectId: null, seconds: 3 * 3600 }],
    days: (extra.week ?? week).map((date) => ({ date, seconds: (worked.has(date) ? 3600 : 0) + (extra.days[date] ?? 0), topProjectId: null })),
    entries: [...[...worked].map((date) => ({ kind: "work", start: at(date, 9), end: at(date, 10), label: `Audit file on ${date}`, projectId: null, parts: [] })), ...extra.entries],
    firstSeen: null, lastSeen: null, apps: [], sites: [], documents: [], timesheet: null,
  }),
}));

const render = async (date = "2026-12-14") => renderToStaticMarkup(await PersonPage({ params: Promise.resolve({ id: "m1" }), searchParams: Promise.resolve({ range: "week", date }) }));
const heads = (html: string) => [...html.matchAll(/class="week-day[^"]*"><span>(\w+)<\/span><span class="week-date"><b>(\d+)<\/b>/g)].map((m) => `${m[1]} ${m[2]}`);

it("draws Saturday's work on a person's week, beside the working days, and leaves out an empty Sunday", async () => {
  const html = await render();
  expect(heads(html)).toEqual(["Mon 14", "Tue 15", "Wed 16", "Thu 17", "Fri 18", "Sat 19"]);
  expect(html).toContain("Audit file on 2026-12-19");
  expect(html).toContain("grid-template-columns:56px minmax(0, 1fr) minmax(0, 1fr) 64px 64px 64px minmax(0, 1fr)");
});

afterEach(() => {
  extra.entries = [];
  extra.days = {};
  extra.timeZone = "Africa/Kigali";
  extra.week = null;
  extra.title = "Associate";
});

it("leaves out a Sunday whose only time is a Saturday block running past midnight, since the block draws on Saturday", async () => {
  extra.entries = [{ kind: "work", start: at("2026-12-19", 23), end: at("2026-12-20", 1), label: "Late filing", projectId: null, parts: [] }];
  extra.days = { "2026-12-20": 3600 };
  expect(heads(await render())).toEqual(["Mon 14", "Tue 15", "Wed 16", "Thu 17", "Fri 18", "Sat 19"]);
});

it("stretches the hours to fit a week's earliest and latest blocks, so none draws outside the grid", async () => {
  extra.entries = [
    { kind: "work", start: at("2026-12-14", 6.5), end: at("2026-12-14", 7.25), label: "Early call", projectId: null, parts: [] },
    { kind: "work", start: at("2026-12-18", 21.5), end: at("2026-12-18", 23), label: "Evening review", projectId: null, parts: [] },
    { kind: "work", start: at("2026-12-17", 23 + 55 / 60), end: at("2026-12-18", 0.5), label: "Late upload", projectId: null, parts: [] },
  ];
  extra.days = {};
  const html = await render();
  const hours = [...html.matchAll(/class="week-hour"[^>]*>([^<]+)</g)].map((m) => m[1]);
  expect([hours[0], hours.at(-1), hours.length]).toEqual(["6 AM", "11 PM", 18]);
  const column = Number(/class="week-col" style="height:(\d+)px"/.exec(html)![1]);
  expect(column).toBe(18 * 52);
  const blocks = [...html.matchAll(/class="week-block[^"]*"[^>]*style="top:([\d.]+)px;height:([\d.]+)px/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
  expect(blocks.length).toBe(6);
  for (const [top, height] of blocks) expect(top >= 0 && top + height <= column).toBe(true);
});

it("keeps late Saturday work on Saturday when Sunday skips midnight", async () => {
  // Chile springs forward at midnight, so 6 September 2026 has no 00:00 there.
  extra.timeZone = "America/Santiago";
  extra.week = ["2026-08-31", "2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04", "2026-09-05", "2026-09-06"];
  extra.entries = [{ kind: "work", start: Date.parse("2026-09-05T23:15:00-04:00"), end: Date.parse("2026-09-05T23:45:00-04:00"), label: "Saturday night upload", projectId: null, parts: [] }];
  const html = await render("2026-08-31");
  const hours = [...html.matchAll(/class="week-hour"[^>]*>([^<]+)</g)].map((m) => m[1]);
  expect(heads(html).at(-1)).toBe("Sat 5");
  expect(html.match(/data-hour="2026-09-05-0"/g)).toHaveLength(2);
  expect([hours[0], hours.at(-1)]).toEqual(["8 AM", "11 PM"]);
  const tops = [...html.matchAll(/class="week-block[^"]*"[^>]*style="top:(-?[\d.]+)px/g)].map((m) => Number(m[1]));
  expect(tops.every((top) => top >= 0)).toBe(true);
});

it("names only the team of someone without a job title", async () => {
  extra.title = "";
  const html = await render();
  expect(html).toContain("Accounting");
  expect(html).not.toContain("· Accounting");
});
