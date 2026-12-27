import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { slides, type HowItWorksProps } from "@/app/how-it-works/HowItWorks";
import { askReports } from "@/lib/data/askReports";
import type { Reports } from "@/lib/data/reports";
import { setAccess } from "@/lib/data";
import { appDb } from "@/lib/db/client";
import HowItWorksPage from "@/app/how-it-works/page";
import { seededDatabase } from "./db";

const signedIn = vi.hoisted(() => ({ memberId: "" }));
vi.mock("@/lib/auth", () => ({ currentSession: async () => signedIn }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`to ${to}`); }, usePathname: () => "/how-it-works" }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const open = async (name: string) => {
  signedIn.memberId = id(name);
  const { props } = (await HowItWorksPage()) as { props: HowItWorksProps };
  return { props, titles: slides(props).map((x) => x.title), text: slides(props).map((x) => `${x.line} ${renderToStaticMarkup(createElement(Fragment, null, x.card)).replace(/<[^>]+>/g, " ")}`).join(" ").replace(/\s+/g, " ") };
};

beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("shows an owner the firm, then what's left to do only while they're setting up", async () => {
  const { props, titles, text } = await open("Paul Mwangi");
  expect(titles).toEqual(["Welcome to Daylens", `This is set up for ${env.tables.orgs[0]!.shortName}`, "Timesheets fill themselves in", "Weeks come to you", "Ask about any week"]);
  expect(props.done).toBe("/overview");
  expect(text).toContain(`${env.tables.teams.length} teams, ${env.tables.members.length} people`);
  expect(text).toContain("send it. You approve it");
  await env.pool.query("update orgs set setup = default");
  const first = await open("Paul Mwangi");
  expect(first.titles.at(-1)).toBe("Four things to do");
  expect(first.props.done).toBe("/setup/firm");
});

it("shows someone who leads a team that team, without themselves, and approving only if they may", async () => {
  await setAccess({ memberId: id("Paul Mwangi") }, id("Mercy Atieno"), { firm: null, teams: { [env.tables.teams.find((t) => t.name === "Accounting")!.id]: "everything" }, leave: false, approve: false, export: false, add: false }, env.db);
  const { props, titles } = await open("Mercy Atieno");
  expect(titles).toEqual(["Mercy, this is Accounting", "Ask about any week"]);
  expect(props.people).toContain("Grace Mukamana");
  expect(props.people).not.toContain("Mercy Atieno");
  expect(props.people).not.toContain("Tomás Herrera");
});

it("asks only what Intelligence can answer", async () => {
  const tamsin = { id: "c", name: "Tamsin Foods", internal: false, seconds: 3600, previousSeconds: 0, projects: [], contributors: [{ name: "Clara Nshuti", seconds: 3600, previousSeconds: 0 }] };
  const data = { weekStart: "2027-01-04", previousWeekStart: "2026-12-28", previousThrough: "2027-01-03", clients: [tamsin], people: [], current: { seconds: 3600, billableSeconds: 3600, approved: 0, unattributedSeconds: 0 }, previous: { seconds: 0, billableSeconds: 0, approved: 0, unattributedSeconds: 0 } } as unknown as Reports;
  for (const question of ["Who worked on Tamsin Foods?", "Which client took the most time?", "How much was billable?"]) {
    expect(askReports(data, question).topic, question).toBeTruthy();
  }
});
