import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import { chromium } from "@playwright/test";
import { Client } from "pg";

const origin = "http://127.0.0.1:" + Number(process.env.PORT || 3131);
const url = new URL(process.env.DATABASE_URL);
assert(["127.0.0.1", "localhost"].includes(url.hostname) && !url.search && url.pathname === "/daylens_bench");
assert(process.env.DAYLENS_DEV_SIGN_IN === "1" && !process.env.CLERK_SECRET_KEY && !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
const pg = new Client({ connectionString: url.href });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const proof = process.env.DAYLENS_PROOF_DIR;
const history = process.argv.includes("--history");
const paths = history ? [
  "/attendance?date=:prior", "/overview?period=month&date=:prior", "/people/:id?range=month&date=:prior",
] : [
  "/overview", "/overview?period=day", "/overview?period=month", "/people",
  "/people/:id", "/people/:id?range=week", "/people/:id?range=month",
  "/attendance", "/directory", "/clients", "/clients/check", "/clients/summary",
  "/timesheets", "/reports", "/intelligence", "/my-week", "/roster", "/totals", "/team",
  "/settings", ...["members", "access", "odoo", "claude", "usage", "audit"].map(tab => "/settings?tab=" + tab),
  "/how-it-works", "/help", "/start", "/setup", ...["firm", "clients", "people", "access", "share", "ready"].map(step => "/setup/" + step),
];
const samples = [];
const roles = ["owner", "lead", "staff"];
const rounds = 3;
const stats = async () => new Map((await pg.query(`
  select userid || ':' || queryid::text as id, calls::int, total_plan_time + total_exec_time as ms, left(query, 100) as label
  from pg_stat_statements where dbid = (select oid from pg_database where datname = current_database())
  and query not like '%pg_stat_statements%'`)).rows.map(r => [r.id, r]));
async function run(page, role, path, address, round) {
  const start = performance.now();
  const response = await page.goto(origin + address);
  const destination = role === "staff" && !["/help", "/start"].includes(path) ? "/my-week"
    : path === "/setup" || (role === "lead" && (path.startsWith("/setup/") || path === "/roster")) || (role === "owner" && path === "/totals") ? "/overview"
    : address.split("?")[0];
  await page.waitForURL(u => u.pathname === destination);
  if (destination.startsWith("/setup/")) await page.locator(".setup h1").first().waitFor();
  if (destination === "/my-week") await page.locator(".week-state").first().waitFor();
  await page.waitForFunction(() => !document.body.innerText.includes("Loading…") &&
    (document.querySelector("main") ?? document.body).innerText.trim().length > 5);
  const snapshot = await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const n = performance.getEntriesByType("navigation")[0];
    return { ttfb: Math.round(n.responseStart), end: Math.round(n.responseEnd),
      kb: Math.round(n.encodedBodySize / 1024), raw: Math.round(n.decodedBodySize / 1024),
      text: document.body.innerText, dest: location.pathname };
  });
  const elapsed = Math.round(performance.now() - start);
  const { text, dest, ...timing } = snapshot;
  const result = { role, path, dest: dest.replace(/\/people\/.+/, "/people/:id"), ...timing, ms: elapsed };
  console.log(round, role, path, result.dest, result.ms, result.kb);
  if (round) samples.push(result);
  if (proof && round === 1) {
    const file = proof + "/" + role + path.replaceAll(/[^a-z0-9]/g, "-");
    await writeFile(file + ".txt", text);
    if (["/overview","/reports","/clients","/my-week","/attendance","/directory","/team","/people/:id?range=week","/start","/setup/clients","/setup/ready"].includes(path))
      await page.screenshot({ path: file + ".png", animations: "disabled" });
  }
  assert(response.ok() && dest !== "/sign-in", role + path);
  if (role === "owner" && path === "/team") assert(text.includes("Couldn’t load"));
  else assert(!text.includes("Couldn’t load"), role + path);
  if (role === "staff" && destination === "/my-week") assert(text.includes("My week") && !text.includes("People report"));
  if (role === "lead" && path === "/settings?tab=usage") assert(!text.includes("Usage") && text.includes("Policy"));
  if (role === "owner" && path === "/setup/ready") assert(text.includes("90 clients") && text.includes("30 people"));
  if (role === "lead" && path === "/people") assert(!text.includes("Tomás Herrera"));
}
const profiles = [];
const clicks = [];
const mode = process.argv.slice(2).find(arg => arg !== "--history") ?? "all";
assert(["pages", "profile", "all"].includes(mode));

function allowed(role, path) {
  if (path === "/setup") return false;
  if (role === "staff") return ["/my-week", "/help", "/start"].includes(path);
  if (role === "owner") return !["/team", "/totals"].includes(path);
  return !path.startsWith("/setup/") && !["/roster", "/settings?tab=usage"].includes(path);
}

// Isolate one authenticated GET from background link prefetch, photos and other browser work.
async function profile(page, role, address) {
  await page.goto("about:blank");
  for (let round = 0; round < rounds; round++) {
    for (const path of paths.filter(p => allowed(role, p))) {
      const before = await stats();
      const start = performance.now();
      const response = await page.request.get(origin + address(path), { maxRedirects: 0 });
      const elapsed = Math.round(performance.now() - start);
      assert(response.ok(), role + path);
      const delta = [...(await stats()).values()].map(r => ({
        label: r.label, ms: r.ms - (before.get(r.id)?.ms ?? 0), calls: r.calls - (before.get(r.id)?.calls ?? 0),
      })).filter(r => r.calls);
      const db = Math.round(delta.reduce((sum, x) => sum + x.ms, 0));
      const queries = delta.reduce((sum, x) => sum + x.calls, 0);
      const top = delta.sort((a, b) => b.ms - a.ms).slice(0, 3).map(x => [Math.round(x.ms), x.label]);
      profiles.push({ role, path, elapsed, db, queries, top });
      console.log("GET", round, role, path, elapsed, db, queries);
      await response.dispose();
    }
  }
  if (proof) await writeFile(proof + "/requests.json", JSON.stringify(profiles));
}

async function interactions(page, role) {
  const staff = role === "staff";
  await page.goto(origin + (staff ? "/my-week" : "/overview"));
  await page.locator(staff ? ".week-state" : ".overview").first().waitFor();
  for (let round = 0; round < rounds; round++) {
    const targets = staff ? ["Earlier", "Later"] : ["/people", "/clients", "/reports", "/timesheets", "/overview"];
    for (const target of targets) {
      const link = page.locator(staff ? 'a[aria-label="' + target + '"]' : '#rail a[href="' + target + '"]');
      await link.waitFor();
      const href = await link.getAttribute("href");
      await link.evaluate(el => {
        el.addEventListener("click", (event) => {
          const start = event.timeStamp;
          const prior = document.querySelector(".header")?.innerText;
          window.feedback = null;
          const observe = () => {
            if (el.getAttribute("aria-current") === "page" || el.getAttribute("aria-disabled") === "true" || document.querySelector(".header")?.innerText !== prior) {
              window.feedback = Math.round(performance.now() - start);
            } else requestAnimationFrame(observe);
          };
          requestAnimationFrame(observe);
        }, { capture: true, once: true });
      });
      await link.click();
      await page.waitForURL(origin + href);
      await page.waitForFunction(() => window.feedback !== null && !document.body.innerText.includes("Loading…"));
      const feedback = await page.evaluate(() => window.feedback);
      assert(Number.isFinite(feedback));
      clicks.push({ role, target, feedback });
      console.log("click", role, target, feedback);
    }
  }
  if (proof) await writeFile(proof + "/clicks.json", JSON.stringify(clicks));
}

try {
  await pg.connect();
  if (proof) await mkdir(proof, { recursive: true });
  const { rows } = await pg.query("select id, name, role from members order by email");
  assert.equal(rows.length, 30);
  const { rows: [size] } = await pg.query(`select count(distinct b.client_id) filter (where c.billable or exists (
    select 1 from client_teams t where t.client_id = c.id))::int clients, max(start)::date - min(start)::date days
    from blocks b left join clients c on c.id = b.client_id`);
  assert(size.clients === 90 && size.days >= 89, "Seed the benchmark firm first");
  const person = rows.find(r => r.role === "employee" && r.name.startsWith("Grace "));
  const { rows: [month] } = await pg.query("select (date_trunc('month', max(date))::date - 1)::text as prior from daily_rollups");
  const address = path => path.replace(":id", person.id).replace(":prior", month.prior);
  for (const role of roles) {
    const user = role === "staff" ? person : rows.find(r => r.role === (role === "lead" ? "admin" : "owner"));
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: "reduce" });
    await page.goto(origin + "/sign-in");
    await page.locator(".app-row", { hasText: user.name }).click();
    await page.waitForURL(u => u.pathname !== "/sign-in");
    if (mode !== "pages") {
      await profile(page, role, address);
      if (!history) await interactions(page, role);
    }
    if (mode !== "profile") for (let round = 0; round <= rounds; round++) {
      for (const path of paths) await run(page, role, path, address(path), round);
      if (proof) await writeFile(proof + "/samples.json", JSON.stringify(samples));
    }
    await page.close();
  }
} finally {
  await pg.end();
  await browser.close();
}

const regressions = [];
function budget(rows, field, limit) {
  const values = Map.groupBy(rows, row => row.role + " " + (row.path ?? row.target));
  for (const [label, group] of values) {
    assert.equal(group.length, rounds);
    const median = group.map(row => row[field]).sort((a, b) => a - b)[Math.floor(rounds / 2)];
    if (median >= limit) regressions.push({ label, field, median, limit });
  }
}
if (mode !== "profile") {
  assert.equal(samples.length, roles.length * paths.length * rounds);
  budget(samples.filter(row => allowed(row.role, row.path)), "ms", 1000);
}
if (mode !== "pages") {
  assert.equal(profiles.length, roles.reduce((n, role) => n + paths.filter(path => allowed(role, path)).length * rounds, 0));
  if (!history) assert.equal(clicks.length, 12 * rounds);
  budget(clicks, "feedback", 100);
  budget(profiles, "elapsed", 1000);
}
if (regressions.length) {
  console.table(regressions);
  throw new Error("Dashboard performance budget exceeded");
}
