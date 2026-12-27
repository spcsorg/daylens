import { mkdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { chromium } from "playwright";

const URL = "http://localhost:3100";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
mkdirSync("pictures", { recursive: true });
const browser = await chromium.launch();
const problems = [];
const attempt = async (name, fn) => { try { await fn(); } catch (e) { problems.push(`${name}: ${e.message.split("\n").slice(0, 3).join(" ")}`); } };
const rows = async (q, v) => (await db.query(q, v)).rows;
const done = (steps) => db.query("update orgs set setup = $1", [JSON.stringify({ done: steps })]);

const draw = await browser.newPage({ viewport: { width: 96, height: 96 } });
const faces = [];
for (const svg of JSON.parse(readFileSync("portraits.json", "utf8"))) {
  await draw.setContent(`<style>body{margin:0}svg{display:block;width:96px;height:96px}</style>${svg}`);
  faces.push(await draw.screenshot({ type: "jpeg", quality: 90 }));
}
await draw.close();
const staff = await rows("select id, org_id from members order by name");
for (const [i, m] of staff.entries()) if (i % 7 !== 6) await db.query("insert into photos (member_id, org_id, jpeg) values ($1, $2, $3) on conflict (member_id) do update set jpeg = excluded.jpeg", [m.id, m.org_id, faces[i % faces.length]]);

const state = () => rows(`select c.id, c.name, c.private,
  (select count(*)::int from projects p where p.client_id = c.id and p.archived_at is null) as projects,
  (select count(*)::int from projects p where p.client_id = c.id and p.archived_at is null and not exists (select 1 from assignments a where a.project_id = p.id)) as empty,
  (select coalesce(array_agg(distinct a.team_id order by a.team_id), '{}') from projects p join assignments a on a.project_id = p.id where p.client_id = c.id and p.archived_at is null and a.team_id is not null) as teams,
  (select coalesce(array_agg(x.team_id order by x.team_id), '{}') from client_teams x where x.client_id = c.id) as listed
  from clients c where c.archived_at is null order by c.name`);

async function open(view, options) {
  const context = await browser.newContext({ reducedMotion: "reduce", permissions: ["clipboard-read", "clipboard-write"], ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on("pageerror", (e) => problems.push(`${view} ${page.url()} ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`${view} ${page.url()} ${m.text().slice(0, 300)}`));
  await page.goto(`${URL}/sign-in`);
  await page.locator("button.app-row", { hasText: "Paul Mwangi" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"));
  const shot = async (name) => {
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(700);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) problems.push(`${view} ${name}: ${wide}px wider than the window`);
    const cut = await page.evaluate(() => [...document.querySelectorAll(".paper-pane, .setup-body, .setup-picked")].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => `${x.className} ${x.scrollWidth}>${x.clientWidth}`));
    if (cut.length) problems.push(`${view} ${name}: scrolls sideways ${cut}`);
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await page.screenshot({ path: `pictures/picked-${view}-${name}.jpg`, type: "jpeg", quality: 82 });
  };
  const next = () => page.getByRole("button", { name: /^Continue/ }).click();
  return { context, page, shot, next };
}

const views = [["light", { viewport: { width: 1440, height: 900 } }], ["dark", { viewport: { width: 1440, height: 900 }, colorScheme: "dark" }], ["phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }], ["1024", { viewport: { width: 1024, height: 768 } }]];
for (const [view, options] of views) {
  await attempt(`${view} clients`, async () => {
    await db.query("delete from assignments");
    await db.query("delete from teams where name like 'Deals%'");
    await db.query("update projects set archived_at = now()");
    await db.query("update clients set private = false");
    await db.query("delete from client_teams where client_id in (select id from clients where archived_at is null order by name limit 2)");
    await done(["welcome"]);
    const { context, page, shot, next } = await open(view, options);
    await page.goto(`${URL}/setup/firm`);
    await shot("1-firm");
    if (view !== "1024") {
      await page.getByRole("button", { name: "Add a team" }).click();
      await page.getByLabel("Team name").last().fill("Deals");
    }
    await next();
    await page.waitForURL("**/setup/clients");
    await shot("2-clients");
    const hidden = page.locator(".sheet-item").first();
    const name = await hidden.locator("b").first().textContent();
    await hidden.locator("summary").click();
    await hidden.getByRole("switch", { name: /private/ }).click();
    await page.waitForTimeout(1200);
    await shot("2-clients-private");
    await hidden.locator("summary").click();
    const team = page.locator(".fold-team", { has: page.locator(".sheet-item") }).first();
    await team.locator("> summary").click();
    await team.locator(".sheet-item summary").first().click();
    await team.locator(".sheet-item").first().scrollIntoViewIfNeeded();
    await shot("2-clients-open");
    const before = await state();
    await next();
    await page.waitForURL("**/setup/people");
    const after = await state();
    const all = (await rows("select id from teams where lead_id is null order by id")).map((x) => x.id);
    if (!after.find((c) => c.name === name)?.private) problems.push(`${view}: ${name} wasn't made private`);
    if (before.some((c) => c.projects)) problems.push(`${view}: clients had projects before Continue`);
    for (const c of after) {
      const want = c.private ? [] : c.listed.length ? c.listed : all;
      if (c.projects < 1 || JSON.stringify([...c.teams].sort()) !== JSON.stringify([...want].sort())) problems.push(`${view}: wrong after Continue ${JSON.stringify(c)}`);
    }
    await page.goto(`${URL}/setup/clients`);
    await next();
    await page.waitForURL("**/setup/people");
    if (JSON.stringify(await state()) !== JSON.stringify(after)) problems.push(`${view}: a second Continue changed something`);
    console.log(`CHECK ${view}: ${after.length} clients, ${after.filter((c) => c.projects).length} with a project, ${after.filter((c) => c.private).length} private with ${after.filter((c) => c.private).flatMap((c) => c.teams).length} teams, ${all.length} teams`);
    await context.close();
  });
  await attempt(`${view} people`, async () => {
    const { context, page, shot } = await open(view, options);
    await page.goto(`${URL}/setup/people`);
    await shot("3-people");
    const team = page.locator(".fold-team", { has: page.locator(".sheet-item") }).nth(1);
    await team.locator("> summary").click();
    await team.locator(".sheet-item summary").first().click();
    await team.locator(".sheet-item").first().scrollIntoViewIfNeeded();
    await shot("3-people-open");
    await page.getByRole("button", { name: "Pick several" }).click();
    for (const i of [1, 2]) await page.locator('.sheet-item [role="checkbox"]:not(:disabled)').nth(i).click();
    await shot("3-people-picked");
    await context.close();
  });
  await attempt(`${view} access`, async () => {
    const { context, page, shot } = await open(view, options);
    if (view === "light") {
      await page.goto(`${URL}/setup/people`);
      await page.getByLabel("Search people").fill("Hana Tesfaye");
      await page.locator(".sheet-item summary").first().click();
      await page.getByRole("button", { name: /^Role for Hana/ }).click();
      await page.getByRole("menuitemradio", { name: /^Director/ }).click();
      await page.waitForTimeout(1500);
    }
    await page.goto(`${URL}/setup/access`);
    await shot("4-access");
    await page.locator(".access-level .pick:enabled").first().click();
    await shot("4-access-levels");
    await page.keyboard.press("Escape");
    await page.locator("summary", { hasText: /^What/ }).click();
    await page.locator("summary", { hasText: /^What/ }).scrollIntoViewIfNeeded();
    await shot("4-access-sees");
    await page.locator("summary", { hasText: /^What/ }).click();
    await page.locator("summary", { hasText: "Who can see" }).click();
    await shot("4-access-who");
    if (await page.locator(".access-person .pick").count()) {
      await page.locator(".access-person .pick").click();
      await page.getByRole("menuitemradio").nth(1).click();
      await shot("4-access-second");
    }
    await context.close();
  });
  await attempt(`${view} ready`, async () => {
    const { context, page, shot } = await open(view, options);
    await page.goto(`${URL}/setup/ready`);
    await shot("5-ready");
    await page.locator(".folder-face").nth(1).click();
    await shot("5-ready-open");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL("**/setup/share");
    await shot("6-share");
    await page.locator("summary", { hasText: "First day" }).click();
    await shot("6-share-calendar");
    await page.locator("summary", { hasText: "First day" }).click();
    await page.locator("summary", { hasText: "Copy a message" }).click();
    await shot("6-share-message");
    await page.locator("summary", { hasText: "Copy a message" }).click();
    await page.getByRole("button", { name: "Copy link" }).click();
    await shot("6-share-copied");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Open Daylens" }).waitFor();
    await shot("7-welcome");
    await context.close();
  });
}
for (const [view, options] of views.slice(0, 1)) {
  await attempt(`${view} dialog`, async () => {
    await done(["welcome", "firm", "clients", "people", "access", "share"]);
    const { context, page, shot } = await open(view, options);
    await page.goto(`${URL}/clients`);
    await page.getByRole("button", { name: "Add clients" }).click();
    await shot("z-dialog");
    await page.locator('[role="dialog"] textarea').nth(1).fill("Birchway Motors, Payroll\nFenwick Textiles, Transfer pricing");
    await page.locator('[role="dialog"]').getByRole("button", { name: "Continue" }).click();
    await shot("z-dialog-check");
    await context.close();
  });
}
await db.query("update clients set archived_at = now()");
await db.query("update members set status = 'deactivated' where name <> 'Paul Mwangi'");
const domain = (await rows("select domains[1] as d from orgs"))[0].d;
for (const [view, options] of views.slice(0, 3)) {
  await attempt(`${view} adding`, async () => {
    await done(["welcome", "firm"]);
    const { context, page, shot, next } = await open(view, options);
    await page.goto(`${URL}/setup/clients`);
    await shot("a-add-clients");
    await page.locator("textarea").nth(0).fill("Hollin Estates, Year-end accounts\nLarkspur Schools, Grant report\nMarlow Bakery, 2026 accounts\nOakmere Hotels");
    await page.locator("textarea").nth(1).fill("Birchway Motors, Payroll\nMarlow Bakery, VAT review");
    await page.locator('input[type="file"]').setInputFiles({ name: "clients.csv", mimeType: "text/csv", buffer: Buffer.from("Client,Code,Project,Team\nDunmore Freight,ZZ1,Customs advice,\nPelham Dairy,ZZ1,Tax return 2026,\nFenwick Textiles,FEN,Transfer pricing,Taxx") });
    await page.getByText("need a look").waitFor();
    await shot("b-check-clients");
    await page.goto(`${URL}/setup/people`);
    await shot("c-add-people");
    await page.locator("textarea").fill(`Clara Nshuti, clara@${domain}, Accounting, Director\nGrace Uwera, grace@${domain}, Accounting, Approver\nBruno Keza, bruno@mail.example, Tax\nEric Habimana, eric@${domain}, Accounting`);
    await next();
    await page.locator(".sheet-item").first().waitFor();
    await shot("d-check-people");
    await page.getByRole("button", { name: "Pick several" }).click();
    for (const i of [0, 1]) await page.locator('.sheet-item [role="checkbox"]:not(:disabled)').nth(i).click();
    await shot("d-check-people-picked");
    await context.close();
  });
}
console.log(problems.length ? `Problems:\n${[...new Set(problems)].join("\n")}` : "No problems.");
await browser.close();
await db.end();
