import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { FirstDays, NotStarted, nudge, SetupLeft } from "@/app/(admin)/overview/FirstDays";
import { daysOf, PaperCalendar } from "@/app/setup/share/PaperCalendar";
import { invitation } from "@/app/setup/share/ShareStep";
import { Photos } from "@/app/ui/Avatar";
import { finishStep, getSetup, getStarted, setAccess, setFirstDay, ValidationError } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { addDays, localDate } from "@/lib/domain/time";
import { seededDatabase } from "./db";

vi.mock("next/navigation", () => ({ usePathname: () => "/setup/share", useRouter: () => ({ push() {}, refresh() {} }) }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const id = (name: string) => env.tables.members.find((m) => m.name === name)!.id;
const as = (name: string) => ({ memberId: id(name) });
const team = (name: string) => env.tables.teams.find((t) => t.name === name)!.id;
const [owner, director] = ["Paul Mwangi", "Hana Tesfaye"];
const LINK = "https://daylens.example/start";
const page = async (name: string, firm = true) =>
  renderToStaticMarkup(createElement(FirstDays, { start: await getStarted(as(name), env.db), link: LINK, firm })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

beforeAll(async () => {
  env = await seededDatabase();
  await setAccess(as(owner), id(director), { firm: null, teams: { [team("Accounting")]: "everything" }, leave: false, approve: true, export: false, add: false }, env.db);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("counts who has started and puts the rest under whoever leads their team", async () => {
  expect(await getStarted(as(owner), env.db)).toMatchObject({ hours: true, left: [], steps: [] });
  const auditor = env.tables.teamMembers.find((r) => r.teamId === team("Accounting") && ![id(owner), id(director)].includes(r.memberId) && env.tables.teamMembers.filter((x) => x.memberId === r.memberId).length === 1)!.memberId;
  const adviser = env.tables.teamMembers.find((r) => r.teamId === team("Advisory") && r.memberId !== id(owner) && env.tables.teamMembers.filter((x) => x.memberId === r.memberId).length === 1)!.memberId;
  const nameOf = (x: string) => env.tables.members.find((m) => m.id === x)!.name;
  await env.pool.query("delete from devices where member_id = any($1)", [[auditor, adviser]]);
  const { left, begun, total } = await getStarted(as(owner), env.db);
  expect(total - begun.length).toBe(2);
  // Hana leads Accounting too, but Diane works in it.
  expect(left).toContainEqual(expect.objectContaining({ you: false, lead: "Diane Ingabire", team: "Accounting", people: [nameOf(auditor)] }));
  expect(left.flatMap((g) => g.people).sort()).toEqual([nameOf(auditor), nameOf(adviser)].sort());
  const theirs = await getStarted(as(director), env.db);
  expect(theirs.left).toMatchObject([{ you: true, team: "Accounting", people: [nameOf(auditor)] }]);
  expect(theirs.steps).toEqual([]);
});

it("shows the photo of each team's lead beside whoever hasn't started", async () => {
  const { left } = await getStarted(as(owner), env.db);
  const saved = Object.fromEntries(env.tables.members.map((m) => [m.id, 1]));
  const html = renderToStaticMarkup(createElement(Photos, { saved }, createElement(NotStarted, { left, link: LINK })));
  expect(left.length).toBeGreaterThan(0);
  for (const g of left) {
    expect(g.leadId).toBe(id(g.lead));
    expect(html).toContain(`src="/photos/${g.leadId}?v=1"`);
  }
});

it("keeps the way back to setup above the page when staff started first", async () => {
  await env.pool.query("update orgs set setup = '{\"done\":[\"welcome\",\"firm\",\"clients\"]}'");
  const start = await getStarted(as(owner), env.db);
  expect(start).toMatchObject({ hours: true, steps: ["people", "access", "share"] });
  const html = renderToStaticMarkup(createElement(SetupLeft, start));
  expect(html).toContain("Three things left to set up.");
  expect(html).toContain('href="/setup"');
  expect(renderToStaticMarkup(createElement(SetupLeft, { steps: [] }))).toBe("");
});

it("shows what's left to set up until it's done, then that nobody has started", async () => {
  await env.pool.query("delete from devices");
  await env.pool.query("delete from daily_rollups");
  await env.pool.query("update orgs set setup = '{\"done\":[\"welcome\",\"firm\",\"clients\"]}'");
  expect(await page(owner)).toMatch(/Three things left before your team can start\. Your firm Clients People Check people Who sees whom Check who sees whom Share the link/);
  await finishStep(as(owner), "people", env.db);
  await finishStep(as(owner), "access", env.db);
  await finishStep(as(owner), "share", env.db);
  expect(await page(owner)).toContain("Your firm is ready. Nobody has started yet.");
  expect(await page(director, false)).toContain("Nobody in your team has started yet.");
});

it("keeps the first day the owner picks, beside the finished steps", async () => {
  const day = addDays(localDate(Date.now(), "Africa/Kigali"), 9);
  await setFirstDay(as(owner), day, env.db);
  expect(await getSetup(as(owner), env.db)).toMatchObject({ firstDay: day, done: ["welcome", "firm", "clients", "people", "access", "share"] });
  await expect(setFirstDay(as(owner), "2020-01-06", env.db)).rejects.toThrow(ValidationError);
  await expect(setFirstDay(as(director), day, env.db)).rejects.toThrow(AccessError);
});

it("writes the messages with the firm's own first day and people", () => {
  const words = invitation({ day: "2027-01-05", link: LINK, from: "Ines Mukamana" });
  expect(words).toContain("on Tuesday 5 January.");
  expect(words).toContain(`open ${LINK}, sign in`);
  expect(words).toMatch(/your own week\.\n\nInes$/);
  expect(nudge({ you: false, lead: "David Mugabo", people: ["Bruno Keza", "Jonas Ndayisaba", "Leon Bizimana"] }, LINK)).toBe(`Hi David, Bruno, Jonas and Leon haven’t started Daylens yet. Could you send this link? ${LINK}`);
  expect(nudge({ you: false, lead: "Clara Nshuti", people: ["Irene Mutoni"] }, LINK)).toContain("Irene hasn’t started");
});

it("hangs the right month on the pad, with days gone by switched off", () => {
  expect(daysOf("2027-01")).toMatchObject({ blanks: 4, days: { length: 31 } });
  const html = renderToStaticMarkup(createElement(PaperCalendar, { value: "2027-01-05", today: "2027-01-02", workingDays: [1, 2, 3, 4, 5], onPick: () => {} }));
  expect(html).toContain("January 2027");
  expect(html).toMatch(/aria-label="Tuesday 5 January" aria-pressed="true"/);
  expect(html).toMatch(/aria-label="Friday 1 January"[^>]*disabled/);
});
