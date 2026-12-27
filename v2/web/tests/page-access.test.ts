import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ClientsPage from "@/app/(admin)/clients/page";
import IntelligencePage from "@/app/(admin)/intelligence/page";
import AdminLayout from "@/app/(admin)/layout";
import OverviewPage from "@/app/(admin)/overview/page";
import ReportsPage from "@/app/(admin)/reports/page";
import MyWeekLayout from "@/app/my-week/layout";
import MyWeekPage from "@/app/my-week/page";
import type { ReportProps } from "@/app/(admin)/reports/parts";
import { appDb } from "@/lib/db/client";
import { loadWaiting } from "@/lib/db/store";
import { seededDatabase } from "./db";

const signedIn = vi.hoisted(() => ({ memberId: "" }));
vi.mock("@/lib/auth", () => ({ currentSession: async () => signedIn }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));
vi.mock("@/lib/db/store", async (original) => {
  const store = await original<typeof import("@/lib/db/store")>();
  return { ...store, loadWaiting: vi.fn(store.loadWaiting) };
});
vi.mock("@/app/my-week/Exit", () => ({ Exit: () => null }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`to ${to}`); },
  usePathname: () => "/my-week", useRouter: () => ({}), useSearchParams: () => new URLSearchParams(),
}));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const owner = "Paul Mwangi", teamAdmin = "Diane Ingabire", approver = "Patrick Mugisha", employee = "Grace Mukamana";
const as = (name: string) => { signedIn.memberId = env.tables.members.find((m) => m.name === name)!.id; };
const open = (page: (props: never) => Promise<ReactNode>, query: Record<string, string> = {}) => page({ searchParams: Promise.resolve(query) } as never);
const report = async (query?: Record<string, string>) => ((await open(IntelligencePage, query)) as ReactElement<ReportProps>).props.data;

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
});
beforeEach(() => as(owner));
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

describe("who can open Intelligence and Clients from the sidebar", () => {
  it("sends employees to My week and approvers to Approvals, as Reports does", async () => {
    for (const page of [ReportsPage, IntelligencePage, ClientsPage]) {
      as(employee);
      await expect(open(page)).rejects.toThrow("to /my-week");
      as(approver);
      await expect(open(page)).rejects.toThrow("to /timesheets");
    }
    as(employee);
    await expect(AdminLayout({ children: null })).rejects.toThrow("to /my-week");
  });

  it("answers a team admin from their teams only, and refuses a team outside them", async () => {
    expect((await report()).teams.length).toBeGreaterThan(2);
    as(teamAdmin);
    expect((await report()).teams.map((t) => t.name).sort()).toEqual(["Audit", "Tax"]);
    const advisory = env.tables.teams.find((t) => t.name === "Advisory")!;
    await expect(report({ team: advisory.id })).rejects.toThrow("outside your admin scope");
  });

  it("keeps old Ask links working, with their week and filters", async () => {
    await expect(open(ReportsPage, { ask: "1" })).rejects.toThrow("to /intelligence?");
    await expect(open(ReportsPage, { date: "2026-11-16", team: "t1", client: "c1", ask: "1" })).rejects.toThrow("to /intelligence?date=2026-11-16&team=t1&client=c1");
  });
});

describe("the sidebar on My week", () => {
  const frame = async () => renderToStaticMarkup(await MyWeekLayout({ children: "the week" }));
  const page = async () => {
    const found = await open(MyWeekPage);
    return isValidElement<{ className: string }>(found) ? found.props.className : null;
  };

  it("stays for owners and team admins, and the page adds no second header", async () => {
    for (const [name, first] of [[owner, "Firm"], [teamAdmin, "Team"]] as const) {
      as(name);
      expect(await frame()).toContain(`<span>${first}</span>`);
      expect(await frame()).toContain('href="/intelligence"');
      expect(await page()).toBe("my-week");
    }
  });

  it("opens without the count when the waiting timesheets can't be counted, and Firm doesn't call it 0", async () => {
    const firm = async () => renderToStaticMarkup(await open(OverviewPage, { date: "2026-11-23" }));
    const toReview = /To review<\/span><span class="stat-value">([^<]*)</;
    expect(await frame()).toContain('class="count"');
    expect((await firm()).match(toReview)![1]).toMatch(/^[1-9]/);
    vi.mocked(loadWaiting).mockImplementation(async (tx) => { await tx.execute(sql`select 1 / 0`); return []; });
    try {
      const html = await frame();
      expect(html).toContain("the week");
      expect(html).toContain("<span>Approvals</span>");
      expect(html).not.toContain('class="count"');
      const page = await firm();
      expect(page.match(toReview)![1]).toBe("—");
      expect(page).toContain(">Review weeks</a>");
    } finally {
      vi.mocked(loadWaiting).mockReset();
    }
    expect(await frame()).toContain('class="count"');
  });

  it("never shows to approvers or employees", async () => {
    for (const name of [approver, employee]) {
      as(name);
      expect(await frame()).toBe("the week");
      expect(await page()).toBe("my-week week-alone");
    }
  });
});

it("names the first page Firm, or Team for a team admin, and passes its week and filters to Intelligence", async () => {
  const html = renderToStaticMarkup(await open(OverviewPage, { date: "2026-11-23" }));
  expect(html).toContain('<h1 class="title">Firm</h1>');
  expect(html).toMatch(/aria-label="Ask Intelligence"[^>]*href="\/intelligence\?date=2026-11-23"/);
  expect(html).not.toContain("Ask Daylens");
  as(teamAdmin);
  expect(renderToStaticMarkup(await open(OverviewPage))).toContain('<h1 class="title">Team</h1>');
});
