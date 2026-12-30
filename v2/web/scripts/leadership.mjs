// From web, use node --import tsx scripts/leadership.mjs with a disposable db:seed fixture.
// Run next dev on port 3131 with DAYLENS_DEV_SIGN_IN=1 and the same DATABASE_URL.
// Set DAYLENS_PROOF_DIR for screenshots and downloads. Requires v2 Playwright, Chromium and pdftotext.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { appDb } from "../lib/db/client.ts";
import { desktopSync } from "../lib/desktop-sync.ts";
import { getReports } from "../lib/data/reports.ts";

const origin = "http://localhost:3131";
const out = process.env.DAYLENS_PROOF_DIR;
const mode = process.argv[2] ?? "all";
assert(["all", "admin", "lead", "phone", "partner", "mobileReports", "secondary", "offline", "timings"].includes(mode));
assert(out && process.env.DAYLENS_DEV_SIGN_IN === "1" && !process.env.CLERK_SECRET_KEY && !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
const url = new URL(process.env.DATABASE_URL);
assert(url.hostname === "localhost" && url.username === "fixture" && url.searchParams.get("host") === `/tmp/daylens-check-${url.port}`);
const db = appDb().$client;
const rows = async (sql, ...params) => (await db.query(sql, params)).rows;
const one = async (...args) => {
  const data = await rows(...args);
  assert.equal(data.length, 1);
  return data[0];
};
const metrics = {};
let browser;
const lead = "Diane Ingabire", partner = "Paul Mwangi";
const button = (area, name) => area.getByRole("button", { name, exact: typeof name === "string" });
async function shot(page, slug, check = true) {
  await page.evaluate(() => document.fonts.ready);
  const overflow = await page.evaluate(() => Array.from(document.querySelectorAll("html, .window, .main, .main > .scroll, .main > .header .title, .main > .header .subhead, .dialog, .approval-queue, .approval-review, .report-body, .report-table, .report-ask"))
    .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1).map(el => [el.className, el.clientWidth, el.scrollWidth]));
  const name = `${page.viewportSize().width === 390 ? "phone" : "desktop"}-${slug}`;
  await page.screenshot({ path: join(out, name + ".png"), animations: "disabled" });
  console.log(name, ...overflow);
  if (check) assert.deepEqual(overflow, []);
}
async function login(actor, mobile) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1360, height: 900 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: "reduce",
  });
  page.setDefaultTimeout(15000);
  await page.goto(origin + "/sign-in");
  await page.getByRole("heading", {name: "Dev sign-in"}).waitFor();
  await page.locator(".app-row", {hasText: actor}).click();
  await page.waitForURL(u => u.pathname !== "/sign-in");
  if (actor === lead || actor === partner) await page.locator(".digest").waitFor();
  const token = (await page.context().cookies(origin)).find(c => c.name === "daylens_session")?.value;
  await one("select 1 from sessions s join members m on s.member_id=m.id where s.session_token=$1 and m.name=$2",token,actor);
  return page;
}
async function nav(page, label) {
  if (page.viewportSize().width === 390) await button(page, "Navigation menu").click();
  await page.getByRole("link", {name: label}).click();
}
async function secondary() {
  const page = await login(partner, true);
  const errors = [];
  page.on("pageerror", error => errors.push(error.name));
  await nav(page, "People report");
  const person = page.locator(".row-link", { hasText: "Aline Uwera" });
  await person.waitFor();
  await shot(page, "people");
  await person.click();
  await page.locator(".week").waitFor();
  const name = page.locator(".person-head .title");
  assert.equal(await name.innerText(), "Aline Uwera");
  assert.equal(await name.evaluate(el => getComputedStyle(el).clipPath), "none");
  await shot(page, "person-week");
  await page.locator(".week-block").first().click();
  await page.locator(".hour").first().waitFor();
  await shot(page, "person-day");
  await page.getByRole("link", { name: "Month" }).click();
  await page.locator(".month").waitFor();
  await shot(page, "person-month");
  await nav(page, "Clients");
  const item = page.locator(".list-panel button.app-row:has(.app-row-name)").nth(1);
  const project = await item.locator(".app-row-name").innerText();
  await item.click();
  await page.locator(".detail-head h2", { hasText: project }).waitFor();
  await shot(page, "project");
  await nav(page, "Attendance and leave");
  await page.locator(".att-table").waitFor();
  await shot(page, "attendance");
  await nav(page, /^Settings/);
  await page.getByLabel("Time zone").waitFor();
  await shot(page, "settings");
  await page.getByRole("link", { name: /^Members/ }).click();
  await page.locator(".who").first().waitFor();
  await shot(page, "members");
  await button(page, "Edit").first().click();
  await page.getByRole("dialog").waitFor();
  await shot(page, "edit-member");
  await button(page, "Cancel").click();
  assert.deepEqual(errors, []);
  await page.close();
}
async function offline() {
  const page = await login("Theo Rukundo", true);
  await page.goto(origin + "/my-week");
  const entry = page.locator('textarea[aria-label^="Description"]').first();
  await entry.fill("Meeting notes");
  const failPost = (route) => route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue();
  await page.route("**/my-week**", failPost);
  await button(page, "Save draft").click();
  const alert = page.getByRole("alert").filter({ hasText: "Check your connection" });
  await alert.waitFor();
  assert.equal(await entry.inputValue(), "Meeting notes");
  const box = await alert.boundingBox();
  assert(box && box.y >= 0 && box.y + box.height <= page.viewportSize().height);
  await shot(page, "draft-offline");
  await page.close();

  const submitted = await login("Grace Mukamana", true);
  await submitted.goto(origin + "/my-week");
  await button(submitted, "Request a change").click();
  await submitted.getByRole("dialog").locator("textarea").fill("Please return my week.");
  await submitted.route("**/my-week**", failPost);
  await button(submitted, "Send request").click();
  const failure = submitted.getByText("Check your connection and try again.");
  await failure.waitFor();
  const retry = Promise.withResolvers();
  await submitted.route("**/my-week**", route => retry.resolve(route), { times: 1 });
  await button(submitted, "Send request").click();
  await button(submitted, "Sending…").waitFor();
  assert.equal(await failure.isVisible(), false);
  await (await retry.promise).abort("internetdisconnected");
  await failure.waitFor();
  await submitted.close();
}
async function run() {
  await mkdir(out, {recursive:true});
  const check = await one(`select current_user = 'fixture' and current_database() = 'postgres' and inet_server_addr() is null and
    count(*) >= 40 and bool_and(email like '%@kestrelvale.example' and (clerk_subject is null or clerk_subject like 'sample:%')) as safe from members`);
  assert(check.safe);
  browser = await chromium.launch({headless:true, executablePath:process.env.HEADLESS_SHELL});
  if (mode === "offline" || mode === "all") await offline();
  if (mode === "secondary" || mode === "all") await secondary();
  if (mode === "admin" || mode === "all") await directory();
  for (const mobile of [false, true]) {
    if (mode === "all" || mode === (mobile ? "phone" : "lead")) await approvals(mobile);
    if (mode === "all" || mode === (mobile ? "mobileReports" : "partner")) await reports(mobile);
  }
  if (mode === "all" || mode === "timings") await timings();
  await writeFile(join(out, mode + ".json"), JSON.stringify(metrics, null, 2));
  console.log(metrics);
}
try {
  await run();
} catch (error) {
  for (const ctx of browser?.contexts() ?? []) for (const page of ctx.pages()) {
    await shot(page, "failure-" + mode, false).catch(() => {});
    console.log(new URL(page.url()).pathname);
  }
  throw error;
} finally {
  await browser?.close();
  await db.end();
}

function pdfText(target) {
  return execFileSync("pdftotext", ["-layout", target, "-"], { encoding: "utf8" }).replace(/\s+/g, " ");
}
async function download(page, folder, format, label) {
  const [saved] = await Promise.all([page.waitForEvent("download"), button(page, label ?? format.toUpperCase()).click()]);
  assert(saved.suggestedFilename().endsWith("." + format));
  const target = join(out, folder + "." + format);
  await saved.saveAs(target);
  if (format === "pdf") return pdfText(target);
  const text = await readFile(target, "utf8");
  return text.trim().split("\r\n").slice(1).map(line => line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(s => s.replace(/^"|"$/g, "")));
}
async function approvals(mobile) {
  const page = await login(lead, mobile);
  await page.getByRole("heading", {name:"Team"}).waitFor();
  await shot(page, "team");
  await page.getByRole("link", {name:"Weekly approvals"}).click();
  const waiting = page.locator(".approval-entry:has(.submitted)");
  await waiting.first().waitFor();
  await shot(page, "approvals");
  const who = (name) => page.locator(".approval-entry").filter({has:page.getByText(name, {exact:true})});
  async function inspect(name) {
    await who(name).locator(".approval-person").click();
    await page.waitForURL(u => u.searchParams.has("sheet"));
    await page.locator(".approval-review h2", {hasText:name}).waitFor();
    await page.locator(".approval-grid").waitFor();
  }
  async function check(name, status, note) {
    await page.waitForURL(u => !u.searchParams.has("sheet"));
    await who(name).locator("." + status).waitFor();
    const record = await one(`select t.status, t.review_note, a.name as approver from timesheets t join members m on m.id=t.member_id
      left join members a on t.approved_by=a.id where m.name=$1 and week_start=(select max(week_start) from timesheets)`, name);
    assert.equal(record.status, status);
    if (note) assert.equal(record.review_note, note);
    assert.equal(record.approver, status === "approved" ? lead : null);
  }
  async function noteAction(action, note) {
    await button(page, action).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("textarea").fill(note);
    await shot(page, action.toLowerCase().replace(" ", "-"));
    await button(dialog, action).click();
  }
  const names = await waiting.locator("b").allTextContents();
  assert(names.length >= 4);
  const [first, second, ...rest] = names;
  await inspect(first);
  await shot(page, "timesheet");
  await button(page, "Approve week").click();
  await check(first, "approved");
  await inspect(first);
  await button(page, "Reopen").waitFor();
  await shot(page, "approved");
  const reopen = "Check this week’s client allocation.";
  await noteAction("Reopen", reopen);
  await check(first, "submitted", reopen);
  await inspect(second);
  const comment = "Please correct the hours on Monday.";
  await noteAction("Send back", comment);
  await check(second, "rejected", comment);
  await button(page, "Select").click();
  for (const name of rest.slice(0,2)) await who(name).getByRole("checkbox").check();
  await shot(page, "bulk-approve");
  await button(page, "Approve 2").click();
  for (const name of rest.slice(0,2)) await check(name, "approved");
  await page.getByLabel("Status").selectOption("approved");
  await page.waitForURL(u => u.searchParams.get("tab") === "approved");
  await page.locator(".approval-entry:has(.approved)").first().waitFor();
  await shot(page, "exports");
  const tag = mobile ? "mobileApprovals" : "approvals";
  const csv = await download(page, tag, "csv");
  const pdf = await download(page, tag, "pdf");
  const expected = await rows(`select m.name, sum(l.hours)::float8 hours from timesheets t join members m on m.id=t.member_id
    join timesheet_lines l on t.id=l.timesheet_id
    where t.week_start=(select max(week_start) from timesheets) and t.status='approved' and m.id in (
      select member_id from team_members where team_id in (select team_id from access_grants g join members a on a.id=g.member_id where a.name=$1 and g.level='everything')
    ) group by m.name`, lead);
  assert.equal(csv.length, expected.length);
  for (const {name, hours} of expected) {
    assert.equal(Number(csv.find(r => r[0] === name)[2]), hours);
    assert(pdf.includes(name) && pdf.includes(String(hours)), name);
  }
  assert(!pdf.includes(second));
  metrics[tag] = {approved:1, reopened:1, sentBack:1, bulkApproved:2, exported:csv.length};
  await page.close();
}

async function directory() {
  const page = await login(partner, false);
  await nav(page, /^People$/);
  await button(page,"Invite people").waitFor();
  await shot(page, "directory");
  await button(page,"Invite people").click();
  const form = page.getByRole("dialog");
  await form.getByText(/Sample directory only/).waitFor();
  const n = 1 + (await one("select count(*)::int as n from members where clerk_subject like 'sample:%'")).n;
  const name = n === 1 ? "Alex Vale" : `Lina Vale ${n}`;
  const email = `staff.${n}@kestrelvale.example`;
  await form.locator('input:not([type="email"])').fill(name);
  await form.locator('[type=email]').fill(email);
  await shot(page, "invite");
  await button(form, "Add person").click();
  const details = page.locator(".directory aside");
  await details.getByRole("heading", {name, exact:true}).waitFor();
  const member = await one(`select id as "memberId", org_id as "orgId" from members where email=$1 and role='employee' and clerk_subject like 'sample:%'`, email);
  assert.deepEqual((await desktopSync(member)).clients, []);
  const select = async (index,label) => {
    const field = details.locator("select").nth(index);
    const [value] = await field.selectOption({label});
    await page.waitForFunction(({index,value}) => {
      const select = document.querySelectorAll(".directory aside select")[index];
      return !select.disabled && select.value === value;
    }, {index,value});
  };
  await select(0,"Accounting");
  await select(1,"Patrick Mugisha");
  const inherited = await desktopSync(member);
  assert(inherited.projects.length > 0);
  const [extra] = await rows(`select id, name from clients where org_id=$1 and archived_at is null and billable and not (id = any($2)) order by name`,
    member.orgId, inherited.clients.map(c=>c.id));
  const blocked = details.getByRole("switch", {name:extra.name, exact:true});
  await blocked.click();
  await details.getByText(/On the Clients page/).waitFor();
  await one(`insert into assignments (org_id, member_id, project_id)
    select org_id, $1, id from projects where client_id=$2 and archived_at is null limit 1 returning id`, member.memberId, extra.id);
  const eligible = await desktopSync(member);
  assert(eligible.projects.some(p => p.clientId === extra.id));
  const toggle = details.getByRole("switch", {name:extra.name, exact:true});
  await toggle.click();
  await details.getByRole("switch", {name:extra.name, exact:true, checked:true}).waitFor();
  const catalog = await desktopSync(member);
  assert(catalog.clients.some(c => c.id === extra.id));
  assert.deepEqual(catalog.projects, eligible.projects);
  await one(`select m.id from members m join members a on a.id=m.approver_id join team_members tm on tm.member_id=m.id join teams t on t.id=tm.team_id
    join client_assignments ca on ca.member_id=m.id where m.id=$1 and a.name='Patrick Mugisha' and t.name='Accounting' and ca.client_id=$2`, member.memberId, extra.id);
  await shot(page, "assignments");
  await button(page, "By client").click();
  await page.locator(".directory-member").first().waitFor();
  await shot(page, "clients");

  await isolation(page, member, name);
  metrics.directory = {sampleMember:true, team:"Accounting", approver:true, inheritedClients:inherited.clients.length, projects:catalog.projects.length,
    directClients:1};
}
async function isolation(page, member, name) {
  const foreign = await one(`insert into orgs(name,short_name,domains,policy,retention)
    select 'Sample Abroad','Abroad',array['abroad.example'],policy,retention from orgs where id=$1 returning id`, member.orgId);
  const forbidden = async (tab, path) => assert.equal((await tab.request.get(origin + path)).status(), 403, path);
  try {
    const other = await one("insert into teams(org_id,name) values ($1,'Outside') returning id", foreign.id);
    const current = await one("select max(week_start)::text as date from timesheets");
    await forbidden(page, `/reports/export?date=${current.date}&team=${other.id}&format=pdf`);
    await assert.rejects(desktopSync({...member, orgId:foreign.id}), /denied/);
    const scoped = await login(lead, false);
    await nav(scoped, /^People$/);
    await scoped.locator(".directory").waitFor();
    assert.equal(await button(scoped,"Invite people").count(),0);
    const team = await one("select id from teams where name='Advisory'");
    await forbidden(scoped, `/reports/export?date=${current.date}&team=${team.id}`);
    await shot(scoped, "scoped-directory");
    await scoped.close();

    const employee = await login(name, false);
    for (const path of ["/reports", "/intelligence", "/clients", "/directory", "/timesheets"]) {
      await employee.goto(origin + path);
      await employee.waitForURL("**/my-week");
      await employee.locator(".my-week").waitFor();
    }
    await forbidden(employee, `/reports/export?date=${current.date}`);
    await forbidden(employee, "/export/timesheets?format=pdf");
    await shot(employee, "employee");
    await employee.close();
  } finally {
    await db.query("delete from orgs where id=$1 and short_name='Abroad'", [foreign.id]);
  }
  await page.close();
  metrics.isolation = {deniedExports:4, redirectedViews:5, deniedCrossOrgSync:true};
}

async function reportContext() {
  const {memberId, weekStart} = await one(`select id as "memberId",
    (select max(week_start)::text from timesheets) as "weekStart" from members where name = $1`, partner);
  return {weekStart, session:{memberId}};
}
async function expectedReport(week) {
  // Independent aggregate over the seeded ledger. The fixture has no client-only blocks.
  const people = await rows(`select m.name, coalesce(sum(r.seconds::float8),0) seconds,
    coalesce(sum(r.billable_seconds::float8),0) billable,
    coalesce(sum(r.seconds::float8) filter(where r.project_id is null),0) unattributed,
    coalesce(bool_or(t.status='approved'),false) approved
    from members m left join daily_rollups r on m.id=r.member_id and r.date between $1::date and $1::date + 6
    left join timesheets t on t.member_id=m.id and t.week_start=$1::date
    where m.status='active' group by m.id`, week);
  const clients = await rows(`select coalesce(c.name,'Unattributed') as name, sum(r.seconds::float8) as seconds
    from daily_rollups r join members m on m.id=r.member_id left join projects p on p.id=r.project_id
    left join clients c on c.id=p.client_id where m.status='active' and r.date between $1::date and $1::date+6
    group by c.name order by seconds desc`, week);
  const sum = key => people.reduce((total, p) => total + Number(p[key]),0);
  return {week, people, clients, seconds:sum("seconds"), billable:sum("billable"), approved:sum("approved"), unattributed:sum("unattributed")};
}
async function reports(mobile) {
  const {weekStart} = await reportContext();
  const page = await login(partner,mobile);
  await page.getByRole("heading",{name:"Firm"}).waitFor();
  await shot(page,"firm");
  await page.goto(origin + "/reports");
  const current = await expectedReport(weekStart);
  const {last} = await one("select ($1::date - 7)::text last",weekStart);
  const prior = await expectedReport(last);
  const hours = seconds => (seconds/3600).toLocaleString("en-GB",{maximumFractionDigits:1})+"h";
  const pct = r => r.seconds ? Math.round(100*r.billable/r.seconds)+"%" : "–";
  const totals = r => [hours(r.seconds),pct(r),String(r.approved),hours(r.unattributed)];
  const find = (rows,name) => rows.find(r=>r.name===name);
  const cards = totals(current);
  cards[2] += " of "+current.people.length;
  assert.deepEqual(await page.locator(".report-metrics strong").allTextContents(),cards);
  const captions = await page.locator(".report-metrics .metric > div").allTextContents();
  totals(prior).forEach((value,i) => assert(captions[i].endsWith("vs "+value), captions[i]));
  const clientNames = [...new Set([...current.clients,...prior.clients].map(c=>c.name))];
  const clients = clientNames.map(name => ({name, now:find(current.clients,name)?.seconds ?? 0, last:find(prior.clients,name)?.seconds ?? 0}));
  const labels = clients.map(c=>`${c.name}, ${hours(c.now)} this week, ${hours(c.last)} last week`);
  const bars = await page.locator(".report-client").evaluateAll(links => links.map(link=>({
    label:link.ariaLabel, width:parseFloat(link.querySelector(".report-bar span").style.width), tick:parseFloat(link.querySelector(".report-bar i").style.left)
  })));
  const max = Math.max(...clients.flatMap(c=>[c.now,c.last]))*1.04;
  assert.equal(bars.length,clients.length);
  for (const bar of bars) {
    const row = clients[labels.indexOf(bar.label.substring("Filter by ".length))];
    assert(row && Math.abs(bar.width-100*row.now/max)<0.001 && Math.abs(bar.tick-100*row.last/max)<0.001,bar.label);
  }
  await page.getByRole("link",{name:"Ask Intelligence"}).click();
  const ask = page.locator(".report-ask");
  await ask.getByRole("textbox").fill("How much was billable?");
  await button(ask,"Send question").click();
  const answer = ask.getByText(/^Billable time was/);
  await answer.waitFor();
  const text = await answer.innerText();
  assert(text.includes(pct(current)) && text.includes(pct(prior)));
  await shot(page,"billable");
  const cells = locator => locator.evaluateAll(rows=>rows.map(row=>Array.from(row.cells,cell=>cell.textContent)));
  await page.goto(origin + "/reports");
  await shot(page,"reports");
  await button(page.locator(".report-people"),"Name").click();
  const table = await cells(page.locator(".report-people tbody tr"));
  const sorted = [...current.people].sort((a,b)=>a.name.localeCompare(b.name,"en"));
  assert.equal(table.length,sorted.length);
  table.forEach(([label,,time,billable,change],i) => {
    const p = sorted[i], delta = p.seconds-find(prior.people,p.name).seconds;
    assert(label.includes(p.name));
    assert.deepEqual([time,billable,change],[hours(p.seconds),pct(p),(delta>0?"↑ ":delta<0?"↓ ":"")+hours(Math.abs(delta))]);
  });
  await shot(page,"sorted");
  const tag = mobile ? "mobileReports" : "reports";
  const csv = await download(page,tag,"csv",/^Export( CSV)?$/);
  const response = await page.request.get(origin+"/reports/export?format=pdf&sort=name&dir=asc&date="+weekStart);
  assert.equal(response.headers()["content-type"], "application/pdf");
  await writeFile(join(out,tag+".pdf"),await response.body());
  const pdf = pdfText(join(out,tag+".pdf"));
  const round = s => String(Math.round(s/36)/100);
  assert.equal(csv.length,2*(1+clients.length+sorted.length));
  for (const period of [current,prior]) {
    const lines = csv.filter(r=>r[0]===period.week);
    assert.deepEqual(lines[0].slice(4),[round(period.seconds),round(period.billable),String(period.approved),round(period.unattributed)]);
    for (const c of clients) assert.equal(lines.find(r=>r[1]==="Client" && r[2]===c.name)[4],round(find(period.clients,c.name)?.seconds ?? 0));
    for (const p of period.people) assert.deepEqual(lines.find(r=>r[1]==="Person" && r[2]===p.name).slice(4,7),
      [round(p.seconds),round(p.billable),String(Number(p.approved))]);
    assert(pdf.includes(period.week) && pdf.includes(round(period.seconds)) && pdf.includes(round(period.billable)));
  }
  metrics[tag] = {cards, previous:totals(prior), clients:clients.length, people:table.length, rows:csv.length};
  await page.close();
}
async function timings() {
  const {weekStart,session} = await reportContext();
  async function measure(count,fn) {
    await fn();
    const samples = [];
    for(let i=0;i<count;i++){
      const start = performance.now();
      await fn();
      samples.push(Math.round((performance.now()-start)*10)/10);
    }
    const sorted = [...samples].sort((a,b)=>a-b);
    const percentile = p => sorted[Math.ceil(count*p)-1];
    return {p50:percentile(0.5), p95:percentile(0.95), samples};
  }
  metrics.getReportsMs = await measure(50,()=>getReports(session,{weekStart}));
  const page = await login(partner,false);
  for (const [route,selector] of [["overview",".digest"],["reports",".report-people tbody tr"]]) {
    metrics[route+"LoadMs"] = await measure(12,async()=>{
      const res = await page.goto(origin+"/"+route,{waitUntil:"domcontentloaded"});
      assert(res.ok());
      await page.locator(selector).first().waitFor();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    });
  }
  await page.close();
}
