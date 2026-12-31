// Exercise the sample firm only, in a fresh browser context per role.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { connect } from "../lib/db/client.ts";
import { setAccess } from "../lib/data/settings.ts";
import { ORG } from "../lib/domain/firm.ts";

const url = new URL(process.env.DATABASE_URL);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/daylens_role_fixture");
assert.equal(process.env.DAYLENS_DEV_SIGN_IN, "1");
assert(!process.env.CLERK_SECRET_KEY && !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
const out = process.env.DAYLENS_PROOF_DIR;
await mkdir(out, { recursive: true });
const actors = { owner: "Paul Mwangi", director: "Diane Ingabire", lead: "Patrick Mugisha", employee: "Grace Mukamana", hr: "Zainab Bello" };
const { db, pool } = connect(url.href);
try {
  const firms = await pool.query("select domains from orgs");
  assert.deepEqual(firms.rows, [{ domains: [ORG.domain] }]);
  const { rows } = await pool.query("select id, name from members where not support");
  const id = (role) => rows.find((r) => r.name === actors[role]).id;
  await setAccess({ memberId: id("owner") }, id("hr"), { hr: true, firm: null, teams: {}, leave: false, approve: false, export: false, add: false }, db);
} finally {
  await pool.end();
}
const pages = {
  employee: ["my-week", "start"],
  lead: ["timesheets", "team"],
  director: ["people", "timesheets", "reports"],
  hr: ["roster", "my-week"],
  owner: ["overview", "directory", "clients", "settings?tab=usage", "intelligence"],
};
const base = "http://127.0.0.1:3257";
const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : { executablePath: "/usr/bin/chromium" });
try {
  for (const [role, paths] of Object.entries(pages)) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(90_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base + "/sign-in");
    await page.locator(".app-row", { hasText: actors[role] }).click();
    await page.waitForURL((u) => u.pathname === ({ employee: "/my-week", lead: "/timesheets", hr: "/roster" }[role] ?? "/overview"));
    await page.waitForLoadState("networkidle");
    for (const path of paths) {
      const response = await page.goto(base + "/" + path);
      assert(response.ok(), role + " " + path + " " + response.status());
      await page.waitForURL(base + "/" + path);
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      const text = await page.locator("body").innerText();
      assert(text.length > 50 && !/Application error|Internal Server Error|couldn’t open this page/i.test(text), role + " " + path);
      if (path === "settings?tab=usage") assert.match(text, /Confirmed charges/);
      if (path === "roster") assert.match(text, /Missing/);

      const windowsStart = path === "start" && process.platform === "win32";
      const download = page.getByRole("button", { name: "Download for Windows" });
      if (windowsStart) await download.waitFor();
      const capture = async (screen) => {
        for (const colorScheme of ["light", "dark"]) {
          await page.emulateMedia({ colorScheme });
          await page.locator(`html[data-theme="${colorScheme}"]`).waitFor({ state: "attached" });
          await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
          await page.screenshot({ path: join(out, role + "-" + screen + "-" + colorScheme + ".png"), caret: "initial" });
        }
      };
      await capture(path.replace("?tab=", "-"));
      if (windowsStart) {
        await page.getByRole("button", { name: /^What .* sees$/ }).click();
        const dialog = page.getByRole("dialog");
        await dialog.getByRole("heading", { name: "What stays off the dashboard" }).waitFor();
        assert.match(await dialog.innerText(), /server passes the conversation and relevant activity to Anthropic/);
        await dialog.getByRole("button", { name: "Close" }).waitFor();
        assert(await dialog.getByRole("heading", { level: 2 }).evaluate((el) => el.getBoundingClientRect().top >= 0));
        await capture("start-privacy");
        const close = dialog.getByRole("button", { name: "Done" });
        await close.scrollIntoViewIfNeeded();
        const target = await close.boundingBox();
        assert(target && target.height >= 44 && target.width >= 72, "Done needs the full welcome button");
        await capture("start-sharing");
        await close.click();
        await dialog.waitFor({ state: "hidden" });
        assert(!process.env.INSTALLER_BUCKET);
        await download.click();
        await page.getByText("The download didn’t start. Try again.").waitFor();
        await capture("unpublished-installer");
      }
      if (path === "team") {
        await page.getByRole("textbox", { name: "Team name" }).fill("Review group");
        await page.getByRole("button", { name: "Make team" }).click();
        const members = page.locator('.team-members [role="switch"]');
        await members.first().waitFor();
        const active = members.and(page.locator('[aria-checked="true"]'));
        const before = await active.count();
        assert(before > 1);
        const person = await active.first().getAttribute("aria-label");
        const toggle = page.getByRole("switch", { name: person, exact: true });
        await toggle.click();
        await page.getByRole("switch", { name: person, exact: true, checked: false }).waitFor();
        await page.waitForLoadState("networkidle");
        await page.reload();
        await page.getByRole("switch", { name: person, exact: true, checked: false }).waitFor();
        assert.equal(await active.count(), before - 1);
        await capture("team-assigned");
        await toggle.click();
        await page.getByRole("switch", { name: person, exact: true, checked: true }).waitFor();
        await page.reload();
        await page.getByRole("heading", { name: "Review group", exact: true }).waitFor();
        await page.getByRole("switch", { name: person, exact: true, checked: true }).waitFor();
        assert.equal(await active.count(), before);
      }
      console.log(role, path, response.status());
    }
    if (role !== "owner") {
      const response = await page.goto(base + "/settings?tab=usage");
      assert(response.ok(), "Expected a safe page after redirect");
      const allowed = { employee: "/my-week", lead: "/settings", hr: "/roster", director: "/settings" };
      await page.waitForURL((u) => u.pathname === allowed[role]);
      await page.waitForLoadState("networkidle");
      if (allowed[role] === "/settings") await page.getByText("Policy", { exact: true }).first().waitFor();
      assert.doesNotMatch(await page.locator("body").innerText(), /Confirmed charges|AI cost|Application error|Internal Server Error/i);
    }
    assert.deepEqual(errors, []);
    await page.context().close();
  }
} finally {
  await browser.close();
}
