import { mkdirSync } from "node:fs";
import assert from "node:assert/strict";
import pg from "pg";
import { chromium } from "playwright";

mkdirSync("pictures", { recursive: true });
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const browser = await chromium.launch();
const origin = "http://localhost:3100";
const errors = [];
for (const theme of ["light", "dark"]) {
  const context = await browser.newContext({ colorScheme: theme, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const opened = [];
  await context.route("https://claude.ai/**", async route => {
    opened.push(new URL(route.request().url()));
    await route.fulfill({ body: "Simulated Claude", contentType: "text/plain" });
  });
  const page = await context.newPage();
  const shot = async label => {
    await page.waitForTimeout(650);
    await page.screenshot({ path: `pictures/picked-${theme}-${label}.jpg`, quality: 90 });
  };
  page.setDefaultTimeout(15000);
  page.on("pageerror", e => errors.push(e.message));
  try {
    await db.query("delete from claude_connections");
    await db.query("update orgs set setup = $1", [JSON.stringify({ done: ["welcome","firm"] })]);
    await page.goto(`${origin}/sign-in`);
    await page.locator("button.app-row", { hasText: "Paul Mwangi" }).click();
    await page.waitForURL(u => !u.pathname.startsWith("/sign-in"));
    for (const entry of ["setup", "clients"]) {
      if (entry === "clients") await db.query("update orgs set setup = $1", [JSON.stringify({done:["welcome","firm","clients","people","access","share"]})]);
      await page.goto(`${origin}/${entry === "setup" ? "setup/clients" : "clients"}`);
      const button = name => page.getByRole("button", { name, exact: true });
      await button(entry === "setup" ? "Add more clients" : "Add clients").first().click();
      const launch = page.getByRole("link", { name: /Open in Claude/ });
      await launch.waitFor();
      await shot(entry);
      const click = async link => {
        const pop = page.waitForEvent("popup");
        await link.click();
        const other = await pop;
        await other.waitForLoadState();
        await other.close();
        await page.bringToFront();
      };
      await click(launch);
      if (entry === "setup") {
        assert.equal(opened.at(-1).searchParams.get("connectorUrl"), "https://work.example/mcp");
        await shot("connect");
        await db.query("insert into claude_connections(org_id,member_id,access_hash,access_expires,refresh_hash,refresh_expires,connected_at) select org_id,id,'mock-a',now()+interval '1 hour','mock-b',now()+interval '1 hour',now() from members where name='Paul Mwangi'");
        await click(page.getByRole("link", { name:"Open in Claude", exact:true }));
      }
      assert.equal(opened.at(-1).pathname, "/new");
      assert.match(opened.at(-1).searchParams.get("q"), /wait for me/);
      await shot(`${entry}-waiting`);
      const name = `Willow ${theme} ${entry}`;
      await db.query("insert into waiting_clients(org_id,member_id,name,project) select org_id,id,$1,'Lease review' from members where name='Paul Mwangi'", [name]);
      await page.getByRole("switch", {name:`Keep ${name} private`}).click();
      await shot(`${entry}-review`);
      assert.equal((await db.query("select id from clients where name=$1",[name])).rowCount,0);
      await button("Add 1").click();
      await button("Add 1").waitFor({state:"hidden"});
      await shot(`${entry}-added`);
      assert.deepEqual((await db.query("select c.private,count(a.id)::int as teams from clients c join projects p on p.client_id=c.id left join assignments a on a.project_id=p.id where c.name=$1 group by c.private",[name])).rows,[{private:true,teams:0}]);
      console.log(theme,entry,"passed, simulated connection and list, zero assignments");
    }
  } catch(e) {
    console.error(e);
    await shot("error");
    errors.push(e.message);
  }
  await context.close();
}
await browser.close();
await db.end();
assert.deepEqual(errors, []);
