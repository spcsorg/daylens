// With the sample app running, pass its local origin and a private directory for screenshots and downloads.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { chromium } from "playwright";

const [, , origin, output] = process.argv;
const local = url => ["localhost", "127.0.0.1"].includes(new URL(url).hostname);
assert.ok(output && local(origin) && local(process.env.DATABASE_URL) && process.env.DAYLENS_DEV_SIGN_IN === "1", "Use a local sample server and database");
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await db.query("begin isolation level repeatable read read only");
const owner = "Paul Mwangi";
const [firm] = (await db.query(`select o.id, o.name, (select count(*)::int from members where org_id=o.id and status='active') as staff,
  date_trunc('week',max(r.date))::date::text as week
  from orgs o join members m on m.org_id=o.id join daily_rollups r on r.org_id=o.id
  where m.name=$1 and m.role='owner' and o.name='Kestrel & Vale Advisory' group by o.id`, [owner])).rows;
assert.ok(firm, "Expected the invented firm");
// An independent aggregation across the sample's member rollups, without the app's report builder.
const rows = (await db.query(`select date_trunc('week',r.date)::date::text as week,
  coalesce(c.name,'Unattributed') as client, sum(r.seconds::float8) as seconds, sum(r.billable_seconds::float8) as billable
  from daily_rollups r join members m on m.id=r.member_id and m.status='active'
  left join projects p on p.id=r.project_id left join clients c on c.id=p.client_id
  where r.org_id=$1 and r.date >= $2::date - 7 group by 1,2 order by 1 desc,3 desc`, [firm.id, firm.week])).rows;
const approvals = (await db.query(`select week_start::text as week, count(*)::int as approved from timesheets t
  join members m on m.id=t.member_id where t.org_id=$1 and t.status='approved' and m.status='active'
  and t.week_start >= $2::date-7 group by 1`, [firm.id, firm.week])).rows;
const people = (await db.query(`select m.name,w.week::text,
  coalesce(sum(r.seconds::float8),0) as seconds, coalesce(sum(r.billable_seconds::float8),0) as billable,
  exists (select 1 from timesheets t where t.member_id=m.id and t.week_start=w.week and t.status='approved')::int as approved
  from members m cross join (values ($2::date),($2::date-7)) w(week)
  left join daily_rollups r on r.member_id=m.id and r.date between w.week and w.week+6
  where m.org_id=$1 and m.status='active' group by m.id,w.week`, [firm.id,firm.week])).rows;
const details = (await db.query(`select p.name as project, m.name as person,
  coalesce(sum(r.seconds::float8) filter(where date >= $2::date),0) as current,
  coalesce(sum(r.seconds::float8) filter(where date < $2::date),0) as previous
  from daily_rollups r join members m on r.member_id=m.id join projects p on p.id=r.project_id join clients c on c.id=p.client_id
  where r.org_id=$1 and m.status='active' and r.date >= $2::date-7 and c.name=$3
  group by grouping sets ((p.name),(m.name))`,[firm.id,firm.week,rows[0].client])).rows;
await db.end();
const totals = [...new Set(rows.map(r => r.week))].map(week => {
  const weekRows = rows.filter(r => r.week === week);
  return { week, seconds: weekRows.reduce((n,r) => n+r.seconds,0), billable: weekRows.reduce((n,r) => n+r.billable,0),
    approved: approvals.find(r => r.week === week)?.approved ?? 0, unassigned: weekRows.find(r => r.client==="Unattributed")?.seconds ?? 0 };
});
assert.equal(totals.length, 2);
const [current, previous] = totals;
const hours = seconds => (seconds/3600).toLocaleString("en-GB",{maximumFractionDigits:1})+"h";
const exact = seconds => {
  const s = Math.round(seconds);
  return [[Math.floor(s/3600),"h"],[Math.floor(s/60)%60,"m"],[s%60,"s"]].filter(([v])=>v).map(([v,u])=>v+u).join(" ") || "0h";
};
const decimal = seconds => String(Math.round(seconds/36)/100);
const clients = [...new Set(rows.map(r => r.client))].map(name => [name,...totals.map(t => hours(rows.find(r => r.week===t.week && r.client===name)?.seconds ?? 0))]);
mkdirSync(output,{recursive:true});
const browser = await chromium.launch({headless:true, executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH});
try {
  for (const [screen,width,height] of [["desktop",1440,960],["phone",390,844]]) {
    const page = await browser.newPage({baseURL:origin, viewport:{width,height}, isMobile:screen==="phone", hasTouch:screen==="phone"});
    page.setDefaultTimeout(10000);
    const file = name => path.join(output,screen+"-"+name);
    const capture = async name => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll(".report-messages,.report-body")].every(e => e.scrollWidth <= e.clientWidth+1)));
      await page.screenshot({path:file(name+".png")});
    };
    await page.goto("/sign-in");
    await page.getByRole("button",{name:new RegExp(owner)}).click();
    await page.waitForURL("**/overview");
    await page.getByRole("heading",{name:"Firm"}).waitFor();
    await capture("firm");
    await page.getByRole("link",{name:"Ask Intelligence"}).click();
    const input = page.getByRole("textbox",{name:"Ask a question"});
    const log = page.getByRole("log");
    const ask = async text => {
      await input.fill(text);
      await input.press("Enter");
      await log.getByText(text,{exact:true}).waitFor();
    };
    await input.waitFor();
    await ask("Total hours");
    await log.getByRole("button",{name:"Ask for a change"}).click();
    await log.getByRole("button",{name:"Table",exact:true}).click();
    const comparison = page.getByRole("table",{name:"Clients comparison"});
    await comparison.getByRole("button",{name:/last week/i}).click();
    const ordered = await comparison.locator("tbody tr").allTextContents();
    assert.ok(ordered.length > 4);
    await log.getByRole("button",{name:"Keep",exact:true}).click();
    await page.reload();
    await page.getByRole("button",{name:"Kept (1)"}).click();
    await comparison.waitFor();
    assert.deepEqual(await comparison.locator("tbody tr").allTextContents(),ordered);
    assert.equal(await comparison.locator("th").last().getAttribute("aria-sort"),"descending");
    await capture("kept");
    await page.getByRole("button",{name:"Export",exact:true}).click();
    const answerDownload = page.waitForEvent("download");
    await page.getByRole("button",{name:"CSV",exact:true}).click();
    const answerFile = await answerDownload;
    assert.equal(answerFile.suggestedFilename(),`intelligence-${firm.week}.csv`);
    const lines = readFileSync(await answerFile.path(),"utf8").trim().split(/\r?\n/);
    assert.equal(lines.length,ordered.length + 2);
    await page.getByRole("button",{name:"Kept",exact:true}).click();
    await input.waitFor();
    const reduced = screen === "phone";
    await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
    const firstPaint = await page.evaluateHandle(() => ({
      answer: new Promise(resolve => document.querySelector(".report-ask > form").addEventListener("submit", () => {
        requestAnimationFrame(() => resolve({
          text: document.querySelector(".report-reply")?.textContent,
          moving: document.querySelector(".report-ask > .header").getAnimations({ subtree: true }).length > 0,
        }));
      }, { once: true })),
    }));
    await ask("How many hours did the firm record this week?");
    const painted = await firstPaint.evaluate(p => p.answer);
    assert.ok(painted.text);
    assert.equal(painted.moving, !reduced);
    const metric = log.locator(".metric");
    assert.equal(await metric.locator("strong").innerText(),hours(current.seconds));
    assert.ok((await metric.innerText()).includes(hours(previous.seconds)));
    const bars = log.locator(".answer-row");
    assert.equal(await bars.count(),4);
    for (const [i,[client,now,prior]] of clients.slice(0,4).entries()) {
      assert.equal(await bars.nth(i).getAttribute("aria-label"),client+", "+now+" this week, "+prior+" last week");
    }
    assert.ok((await log.innerText()).includes(exact(current.seconds)));
    await capture("hours");
    await ask("Compare that with last week");
    const table = log.getByRole("table",{name:"Clients comparison"});
    const values = await table.locator("tbody tr").evaluateAll(rs => rs.map(r=>[...r.cells].map(c=>c.innerText)));
    assert.deepEqual(values,clients);
    assert.ok((await log.innerText()).includes(exact(Math.abs(current.seconds-previous.seconds))));
    await table.getByRole("button",{name:/Last week/}).click();
    assert.equal(await table.locator("th").last().getAttribute("aria-sort"),"descending");
    await capture("comparison");
    await ask("Which client had the most hours?");
    for (const [prompt,dimension,key] of [["Show projects","Projects","project"],["Who worked on it?","People","person"]]) {
      await ask(prompt);
      const detail = log.getByRole("table",{name:dimension+" comparison"});
      const body = await detail.locator("tbody tr").evaluateAll(rs => rs.map(r=>[...r.cells].map(c=>c.innerText)));
      assert.deepEqual(body.sort(),details.filter(d=>d[key]).map(d=>[d[key],hours(d.current),hours(d.previous)]).sort());
    }
    await capture("client");
    await page.goto("/reports");
    const metrics = await page.locator(".report-metrics strong").allInnerTexts();
    assert.deepEqual(metrics,[hours(current.seconds),Math.round(100*current.billable/current.seconds)+"%",current.approved+" of "+firm.staff,hours(current.unassigned)]);
    await capture("report");
    for (const fmt of ["csv","pdf"]) {
      const download = page.waitForEvent("download");
      await page.getByRole("button",{name:"Export "+fmt.toUpperCase()}).click();
      const saved=file("reports."+fmt);
      await (await download).saveAs(saved);
      const text=fmt==="pdf" ? execFileSync("pdftotext",["-layout",saved,"-"],{encoding:"utf8"}) : readFileSync(saved,"utf8");
      const flat=text.replace(/[,\s]+/g," ");
      for (const t of totals) assert.ok(flat.includes([t.week,"Total",firm.name,decimal(t.seconds),decimal(t.billable),t.approved,decimal(t.unassigned)].join(" ")),t.week+" totals");
      for (const r of rows) assert.ok(flat.includes([r.week,"Client",r.client,decimal(r.seconds)].join(" ")),r.client);
      const lines = text.split(/\r?\n/).map(l=>l.replace(/[,\s]+/g," ").trim());
      for (const p of people) {
        const line = lines.find(l=>l.startsWith([p.week,"Person",p.name,""].join(" ")));
        assert.ok(line?.endsWith(" "+[decimal(p.seconds),decimal(p.billable),p.approved].join(" ")),fmt+" "+p.name+" "+line);
      }
    }
    console.log(screen,metrics,"client comparisons",values.length,"CSV and PDF matched");
    await page.close();
  }
  writeFileSync(path.join(output,"sql.json"),JSON.stringify({totals,rows,people,details},null,2));
} finally { await browser.close(); }
