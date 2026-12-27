import { mkdirSync } from "node:fs";
import pg from "pg";
import { chromium } from "playwright";

const URL = "http://localhost:3100";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const setup = (value) => db.query("update orgs set setup = $1", [JSON.stringify(value)]);
mkdirSync("pictures", { recursive: true });
const browser = await chromium.launch();
const problems = [];

async function open(owner, { scheme = "light", width = 1440, height = 900 } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, reducedMotion: "reduce", permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  page.on("pageerror", (e) => problems.push(`${page.url()} ${e.message}`));
  page.on("console", (m) => m.type() === "error" && problems.push(`${page.url()} ${m.text()}`));
  await page.goto(`${URL}/sign-in`);
  await page.locator("button.app-row", { hasText: owner }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"));
  const shot = async (name, path) => {
    if (path) await page.goto(URL + path);
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(600);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) problems.push(`${name}: page is ${wide}px wider than the window`);
    await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
    await page.screenshot({ path: `pictures/${name}.png` });
  };
  return { page, shot, close: () => context.close() };
}
const attempt = async (name, fn) => { try { await fn(); } catch (e) { problems.push(`${name}: ${e.message.split("\n")[0]}`); } };

const views = [["light", {}], ["dark", { scheme: "dark" }], ["1024", { width: 1024, height: 768 }], ["phone", { width: 390, height: 844 }]];
for (const [view, options] of views) {
  await setup({ done: [] });
  await attempt(`${view} slides`, async () => {
    const o = await open("Paul Mwangi", options);
    for (let i = 1; i <= 6; i++) {
      await o.shot(`${view}-slide-${i}`);
      if (i < 6) await o.page.getByRole("button", { name: "Continue" }).click();
    }
    await o.page.locator(".wl-continue").click();
    await o.page.waitForURL("**/setup/firm");
    await o.shot(`${view}-your-firm`);
    await o.page.getByRole("button", { name: /^Remove Audit/ }).click();
    await o.page.getByRole("button", { name: "Add a team" }).click();
    await o.page.getByLabel("Team name").last().fill("Deals");
    await o.page.getByLabel("The day ends").fill("07:00");
    await o.shot(`${view}-your-firm-wrong`);
    await o.page.getByLabel("The day ends").fill("17:30");
    await o.page.getByRole("button", { name: "Remove Deals" }).click();
    await o.page.getByRole("button", { name: "Continue" }).click();
    await o.page.waitForURL("**/setup/clients");
    await o.shot(`${view}-clients`);
    await o.shot(`${view}-people`, "/setup/people");
    if (view === "light") {
      await o.page.getByRole("button", { name: /^Role for/ }).first().click();
      await o.shot(`${view}-people-role`);
    }
    await o.shot(`${view}-access`, "/setup/access");
    if (view === "light") {
      await o.page.locator(".setup-levels label", { hasText: "Statistics" }).first().hover();
      await o.shot(`${view}-access-statistics`);
    }
    await o.shot(`${view}-ready`, "/setup/ready");
    await o.page.locator(".folder-face").nth(1).click();
    await o.shot(`${view}-ready-open`);
    await o.shot(`${view}-share`, "/setup/share");
    await o.page.getByRole("button", { name: "Copy link" }).click();
    await o.shot(`${view}-share-copied`);
    await o.page.getByText("Copy a message with it").click();
    await o.shot(`${view}-share-message`);
    await o.page.getByRole("button", { name: "Continue" }).click();
    await o.shot(`${view}-welcome-end`);
    await o.close();
  });
  await attempt(`${view} rest`, async () => {
    await setup({ done: ["welcome", "firm", "clients"] });
    const o = await open("Paul Mwangi", options);
    await o.shot(`${view}-firm-setup-left`, "/overview");
    await setup({ done: ["welcome", "firm", "clients", "people", "access", "share"] });
    await o.shot(`${view}-firm`, "/overview");
    await o.shot(`${view}-clients-page`, "/clients");
    await attempt(`${view} clients`, async () => {
      if (view !== "phone") {
        await o.page.getByRole("button", { name: "Edit Lakeside Breweries" }).first().click();
        await o.shot(`${view}-client-open`);
        if (view === "light") {
          await o.page.getByRole("button", { name: "Add someone" }).click();
          await o.shot(`${view}-client-add-someone`);
          await o.page.getByRole("menuitemradio").nth(6).click();
          await o.page.getByText(/^Added .* to Lakeside/).waitFor();
          await o.shot(`${view}-client-added`);
        }
        await o.page.getByRole("button", { name: "Cancel" }).click();
      }
      await o.page.locator(".client-project").first().click();
      await o.shot(`${view}-project-open`);
      await o.page.getByRole("button", { name: "All clients" }).click();
      await o.page.getByRole("button", { name: "Add clients" }).click();
      await o.shot(`${view}-dialog-add`);
      await o.page.locator('[role="dialog"] textarea').nth(1).fill("Birchway Motors, Payroll\nLakeside Breweries\nFenwick Textiles, Transfer pricing\nQuayside Clinic");
      await o.page.getByRole("button", { name: "Continue" }).click();
      await o.shot(`${view}-dialog-check`);
      if (view === "light") {
        await o.page.locator('[role="dialog"] .btn.primary').click();
        await o.page.getByText(/^Added 3 clients/).waitFor();
        await o.shot(`${view}-clients-after`);
      }
    });
    await o.shot(`${view}-people-page`, "/directory");
    await o.page.locator(".directory-people .row-link").nth(1).click();
    await o.shot(`${view}-person`);
    await o.page.keyboard.press("Escape");
    await o.page.getByRole("button", { name: "Invite people" }).click();
    await o.page.getByRole("button", { name: /^Role:/ }).click();
    await o.shot(`${view}-invite`);
    await o.close();
    const d = await open("Diane Ingabire", options);
    await d.shot(`${view}-lead-slide`, "/how-it-works");
    await d.close();
  });
}
// Before anyone has started: no computers and no hours.
await db.query("truncate daily_rollups, blocks, devices cascade");
for (const [view, options] of views) {
  await attempt(`${view} first days`, async () => {
    await setup({ done: ["welcome", "firm", "clients"] });
    const o = await open("Paul Mwangi", options);
    await o.shot(`${view}-first-setup-left`, "/overview");
    await setup({ done: ["welcome", "firm", "clients", "people", "access", "share"] });
    await o.shot(`${view}-first-nobody`, "/overview");
    await o.close();
  });
}
// A firm whose clients were loaded without a team, a project or anyone on them.
for (const [view, options] of views.filter(([v]) => v === "light" || v === "dark" || v === "phone")) {
  await attempt(`${view} loaded`, async () => {
    await db.query("begin; delete from assignments; delete from client_teams; update projects set archived_at = now(); commit");
    await setup({ done: ["welcome", "firm"] });
    const o = await open("Paul Mwangi", options);
    await o.shot(`picked-${view}-loaded-clients`, "/setup/clients");
    await o.page.getByRole("button", { name: "Continue" }).click();
    await o.page.waitForURL("**/setup/people");
    await o.shot(`picked-${view}-loaded-ready`, "/setup/ready");
    await o.shot(`picked-${view}-loaded-clients-page`, "/clients");
    await o.close();
  });
}
// A firm that starts empty. Its lists are hidden, not deleted, so the owner can still sign in.
await db.query("update clients set archived_at = now()");
await db.query("update members set status = 'deactivated' where email <> (select email from members where name = 'Paul Mwangi')");
const domain = (await db.query("select domains[1] as d from orgs")).rows[0].d;
for (const [view, options] of views) {
  await attempt(`${view} paste`, async () => {
    await setup({ done: ["welcome"] });
    const o = await open("Paul Mwangi", options);
    await o.shot(`${view}-add-clients`, "/setup/clients");
    const boxes = o.page.locator("textarea");
    await boxes.nth(0).fill("Hollin Estates, Year-end audit\nLarkspur Schools, Grant audit\nMarlow Bakery, 2026 audit\nOakmere Hotels");
    await boxes.nth(1).fill("Birchway Motors, Payroll\nMarlow Bakery, VAT review");
    await o.shot(`${view}-add-clients-typed`);
    if (view === "light") {
      await o.page.locator('input[type="file"]').setInputFiles({ name: "clients.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
      await o.page.getByRole("alert").first().waitFor();
      await o.shot(`${view}-add-clients-refused`);
    }
    await o.page.locator('input[type="file"]').setInputFiles({ name: "clients.csv", mimeType: "text/csv", buffer: Buffer.from("Client,Code,Project,Team\nDunmore Freight,ZZ1,Customs advice,\nPelham Dairy,ZZ1,Tax return 2026,\n,,VAT review,\nFenwick Textiles,FEN,Transfer pricing,Taxx") });
    await o.page.getByText("need a look").waitFor();
    await o.shot(`picked-${view}-check-clients-fix`);
    for (const x of ["Pelham Dairy", "Fenwick Textiles", "this line"]) { await o.page.getByRole("button", { name: `Remove ${x}` }).first().click({ force: true }); }
    await o.shot(`${view}-check-clients`);
    if (view === "light") {
      await o.page.getByRole("button", { name: "Continue" }).click();
      await o.page.waitForURL("**/setup/people");
      await o.shot(`${view}-add-people`);
      await o.shot(`${view}-saved-clients`, "/setup/clients");
    }
    await o.shot(`${view}-add-people`, "/setup/people");
    await o.page.locator("textarea").fill(`Clara Nshuti, clara.${view}@${domain}, Audit, Director\nGrace Uwera, grace.${view}@${domain}, Audit, Approver\nBruno Keza, bruno@mail.example, Tax\nEric Habimana, eric.${view}@${domain}, Audit`);
    await o.page.getByRole("button", { name: "Continue" }).click();
    await o.shot(`${view}-check-people`);
    if (view === "light") {
      await o.page.getByRole("button", { name: "Continue with 3" }).click();
      await o.page.waitForURL("**/setup/access");
      await o.shot(`${view}-access-new`);
      await o.shot(`${view}-saved-people`, "/setup/people");
      await db.query("update clients set archived_at = now()");
      await db.query("update members set status = 'deactivated' where name in ('Clara Nshuti', 'Grace Uwera', 'Eric Habimana')");
    }
    await o.close();
  });
}
console.log(problems.length ? `Problems:\n${[...new Set(problems)].join("\n")}` : "No problems.");
await browser.close();
await db.end();
