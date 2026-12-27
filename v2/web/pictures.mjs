import { mkdirSync } from "node:fs";
import pg from "pg";
import { chromium } from "playwright";

const URL = "http://localhost:3100";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
mkdirSync("pictures", { recursive: true });
const browser = await chromium.launch();
const problems = [];
const attempt = async (name, fn) => { try { await fn(); } catch (e) { problems.push(`${name}: ${e.message.split("\n")[0]}`); } };
const state = async () => (await db.query(`select c.name, c.private,
  (select count(*)::int from projects p where p.client_id = c.id and p.archived_at is null) as projects,
  (select count(*)::int from projects p where p.client_id = c.id and p.archived_at is null and not exists (select 1 from assignments a where a.project_id = p.id)) as empty,
  (select count(distinct a.team_id)::int from projects p join assignments a on a.project_id = p.id where p.client_id = c.id and p.archived_at is null) as teams
  from clients c where c.archived_at is null order by c.name`)).rows;

for (const [view, options] of [["light", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
  await attempt(view, async () => {
    await db.query("delete from assignments");
    await db.query("delete from client_teams");
    await db.query("update projects set archived_at = now()");
    await db.query("update clients set private = (id = (select id from clients where archived_at is null order by name limit 1))");
    await db.query("update orgs set setup = $1", [JSON.stringify({ done: ["welcome"] })]);
    const context = await browser.newContext({ viewport: options, reducedMotion: "reduce" });
    const page = await context.newPage();
    page.setDefaultTimeout(60000);
    page.on("pageerror", (e) => problems.push(`${view} ${page.url()} ${e.message}`));
    page.on("console", (m) => m.type() === "error" && problems.push(`${view} ${page.url()} ${m.text()}`));
    const shot = async (name) => {
      await page.waitForLoadState("networkidle").catch(() => {});
      await page.waitForTimeout(600);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (wide > 0) problems.push(`${view} ${name}: ${wide}px wider than the window`);
      await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
      await page.screenshot({ path: `pictures/picked-${view}-${name}.png` });
    };
    const next = () => page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.goto(`${URL}/sign-in`);
    await page.locator("button.app-row", { hasText: "Paul Mwangi" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"));
    await page.goto(`${URL}/setup/firm`);
    await page.getByRole("button", { name: "Add a team" }).click();
    await page.getByLabel("Team name").last().fill(`Deals ${view}`);
    await shot("1-firm");
    await next();
    await page.waitForURL("**/setup/clients");
    await shot("2-clients");
    const before = await state();
    await next();
    await page.waitForURL("**/setup/people");
    await shot("3-people");
    const after = await state();
    const all = (await db.query("select count(*)::int as n from teams where lead_id is null")).rows[0].n;
    const saved = (await db.query("select count(*)::int as n from teams where name = $1", [`Deals ${view}`])).rows[0].n;
    console.log(`CHECK ${view}: ${before.length} clients, ${before.filter((c) => c.projects).length} with a project before; ${after.filter((c) => c.projects).length} of ${after.length} after; ${all} teams, new team saved ${saved}`);
    console.log(`CHECK ${view} private: ${JSON.stringify(after.filter((c) => c.private))}`);
    if (before.some((c) => c.projects)) problems.push(`${view}: clients had projects before Continue`);
    if (saved !== 1) problems.push(`${view}: the new team wasn't saved`);
    for (const c of after) if (c.projects < 1 || (c.private ? c.teams !== 0 : c.empty || c.teams !== all)) problems.push(`${view}: wrong after Continue ${JSON.stringify(c)}`);
    await page.goto(`${URL}/setup/clients`);
    await next();
    await page.waitForURL("**/setup/people");
    if (JSON.stringify(await state()) !== JSON.stringify(after)) problems.push(`${view}: a second Continue changed something`);
    await context.close();
  });
}
console.log(problems.length ? `Problems:\n${[...new Set(problems)].join("\n")}` : "No problems.");
await browser.close();
await db.end();
