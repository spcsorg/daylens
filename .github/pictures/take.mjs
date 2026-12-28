import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { chromium } from 'playwright-core'
const OUT = process.env.OUT + '/', TMP = '/tmp/raw/'
const V = {
  old: { url: 'http://127.0.0.1:3918', db: process.env.OLD_DB, dir: process.env.GITHUB_WORKSPACE + '/old/v2/web' },
  now: { url: 'http://127.0.0.1:3917', db: process.env.NEW_DB, dir: process.env.GITHUB_WORKSPACE + '/new/v2/web' },
}
const sql = (v, q) => execFileSync('psql', [V[v].db, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', q]).toString().trim()
const both = (q) => { sql('old', q); sql('now', q) }
const b = await chromium.launch({ channel: 'chrome' })
let failed = 0
async function part(name, fn) { try { await fn() } catch (e) { failed++; console.log('STOPPED', name, String(e).slice(0, 900)) } }
const HIDE = 'nextjs-portal{display:none!important}*,*::before,*::after{transition:none!important}'

const ctx = {}
async function as(v, name, fresh) {
  const k = v + name; if (ctx[k] && !fresh) return ctx[k]
  const c = await b.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB', timezoneId: 'Africa/Kigali' }), p = await c.newPage(); p.setDefaultTimeout(45000)
  p.on('pageerror', (e) => console.log(v, name, 'PAGE ERROR', e.message.slice(0, 300)))
  p.on('response', (r) => { if (r.status() >= 400) console.log(v, name, r.status(), new URL(r.url()).pathname) })
  await p.goto(V[v].url + '/sign-in'); await p.getByText(name, { exact: true }).first().click(); await p.waitForURL((u) => !/sign-in/.test(u.pathname))
  return (ctx[k] = p)
}
// Outlines what a selector or a piece of text finds. "text=Core hours>.stat" takes the nearest .stat around that text.
async function mark(p, list) {
  return p.evaluate((list) => {
    document.querySelectorAll('[data-mk]').forEach((e) => { e.style.outline = ''; e.style.outlineOffset = ''; e.removeAttribute('data-mk') })
    let n = 0
    for (const m of list) {
      let found = []
      if (m.startsWith('text=')) {
        const [t, up] = m.slice(5).split('>')
        found = [...document.querySelectorAll('body *')].filter((e) => !/SCRIPT|STYLE/.test(e.tagName) && [...e.childNodes].some((x) => x.nodeType === 3) && (e.innerText || e.textContent || '').includes(t) && ![...e.children].some((c) => (c.innerText || '').includes(t)))
        if (up) found = found.map((e) => e.closest(up)).filter(Boolean)
      } else found = [...document.querySelectorAll(m)]
      for (const e of new Set(found)) { const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue; e.dataset.mk = 1; e.style.outline = '2.5px solid #ff7a00'; e.style.outlineOffset = '2px'; n++ }
    }
    return n
  }, list)
}
async function snap(v, key, who, path, o) {
  const p = await as(v, who), side = v === 'old' ? o.old : o.now
  await p.setViewportSize({ width: o.w ?? 1280, height: o.h ?? 800 }); await p.emulateMedia({ colorScheme: 'light' })
  if (path) { await p.goto(V[v].url + path, { waitUntil: 'networkidle' }); await p.addStyleTag({ content: HIDE }) }
  if (side.act) await side.act(p)
  await p.mouse.move(640, 1)
  await p.waitForTimeout(500)
  const n = await mark(p, side.mark ?? [])
  const bad = await p.evaluate(() => document.body.innerText.match(/something went wrong|couldn.t load|application error|could not/i)?.[0])
  console.log(key, v, 'outlined', n, bad ? 'SAYS ' + bad : '', new URL(p.url()).pathname + new URL(p.url()).search)
  for (const scheme of ['light', 'dark']) {
    await p.emulateMedia({ colorScheme: scheme }); await p.waitForTimeout(500)
    await p.screenshot({ path: TMP + key + '-' + v + '-' + scheme + '.png', animations: 'disabled' })
  }
  await p.emulateMedia({ colorScheme: 'light' })
}
const sheet = await b.newPage()
async function join(key, title, sides, w) {
  for (const scheme of ['light', 'dark']) {
    const dark = scheme === 'dark', bg = dark ? '#0b0d10' : '#eef1f4', ink = dark ? '#fff' : '#111'
    const img = (v) => 'data:image/png;base64,' + readFileSync(TMP + key + '-' + v + '-' + scheme + '.png').toString('base64')
    await sheet.setViewportSize({ width: sides.length * (w + 24) + 24, height: 400 })
    await sheet.setContent('<body style="margin:0;background:' + bg + ';color:' + ink + ';font:600 26px system-ui;padding:20px 24px;box-sizing:border-box"><div style="margin-bottom:14px">' + title + '</div><div style="display:flex;gap:24px;align-items:flex-start">' +
      sides.map((v) => '<div><div style="color:#ff7a00;font-size:20px;margin-bottom:8px">' + (v === 'old' ? 'BEFORE' : 'NOW') + '</div><img style="display:block;width:' + w + 'px" src="' + img(v) + '"></div>').join('') + '</div></body>')
    await sheet.waitForTimeout(200)
    await sheet.screenshot({ path: OUT + key + '-' + scheme + '.jpg', type: 'jpeg', quality: 86, fullPage: true })
  }
}
/** One picture: before and now, or now alone when the page is new. */
const pic = (key, title, who, path, o) => part(key, async () => {
  const sides = o.old ? ['old', 'now'] : ['now']
  for (const v of sides) await snap(v, key, typeof who === 'string' ? who : who[v], typeof path === 'function' ? path(v) : path, o)
  await join(key, title, sides, o.w ?? 1280)
})

// ---- the same invented week in both
const last = sql('now', "select (date_trunc('week', now() at time zone 'Africa/Kigali') - interval '7 days')::date"), sat = sql('now', "select date '" + last + "' + 5"), sun = sql('now', "select date '" + last + "' + 6")
const idOf = (v, name) => sql(v, "select id from members where name = '" + name + "'")
console.log('week', last, 'saturday', sat)
sql('now', "update orgs set setup = '{\"done\":[\"welcome\",\"firm\",\"clients\",\"people\",\"access\",\"share\"]}'")
await part('data', async () => {
  for (const v of ['old', 'now']) {
    const g = idOf(v, 'Grace Mukamana')
    sql(v, "delete from timesheets where member_id = '" + g + "' and week_start = '" + last + "'")
    const two = sql(v, "select project_id from daily_rollups where member_id = '" + g + "' and project_id is not null group by 1 order by sum(seconds) desc limit 2").split('\n')
    sql(v, "delete from daily_rollups where member_id = '" + g + "' and date = '" + sat + "'")
    sql(v, "insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds) select org_id, id, '" + sat + "', x.p::uuid, x.s, 0, 0, 0 from members, (values ('" + two[0] + "', 4140), ('" + two[1] + "', 360)) as x(p, s) where id = '" + g + "'")
    const alice = sql(v, "select id from timesheets where week_start = '" + last + "' and member_id = '" + idOf(v, 'Alice Iradukunda') + "'")
    sql(v, "update timesheets set status = 'submitted', review_note = 'Check Monday', approved_by = null, approved_at = null, submitted_at = '" + sun + " 15:00+02' where id = '" + alice + "'")
    sql(v, "update timesheets set review_note = null where id = '" + alice + "'")
    sql(v, "update timesheet_lines set hours = hours + 6 where ctid = (select ctid from timesheet_lines where timesheet_id = '" + alice + "' order by date limit 1)")
    console.log(v, 'sent weeks', sql(v, "select status, count(*) from timesheets where week_start = '" + last + "' group by 1").replace(/\n/g, ', '))
  }
})
await part('odoo row', async () => both("insert into odoo_connections (org_id, url, database, login, api_key) select id, 'https://odoo.kestrelvale.example', 'kestrelvale', 'daylens@kestrelvale.example', 'v1:invented' from orgs on conflict do nothing"))
await part('leave sync row', async () => sql('now', "update odoo_connections set leave_sync = true, leave_synced_at = now() - interval '3 hours', leave_skipped = '[{\"name\":\"Ken Baraka\",\"reason\":\"Half a day, which Daylens leaves out.\"}]'"))
await part('leave from odoo', async () => sql('now', "update leave set odoo_id = 101 where id = (select id from leave where starts_on <= now()::date order by ends_on desc limit 1)"))
await part('clients', async () => {
  sql('now', "insert into client_teams (org_id, client_id, team_id) select distinct p.org_id, p.client_id, a.team_id from assignments a join projects p on p.id = a.project_id where a.team_id is not null on conflict do nothing")
  sql('now', "update clients set private = true where code = 'RZP'")
  sql('now', "insert into waiting_clients (org_id, member_id, name, project, team_id) select m.org_id, m.id, x.n, x.p, (select id from teams where name = x.t limit 1) from members m, (values ('Harbour Foods', '', null), ('Imbuto Farms', '', 'Tax'), ('Sable Insurance', 'Claims review', 'Advisory'), ('Nyota Telecom', 'Pricing study', 'Tax')) as x(n, p, t) where m.name = 'Paul Mwangi'")
  console.log('clients under teams', sql('now', 'select count(*) from client_teams'))
})
const skin = ['#6b4226', '#8d5a3a', '#4f2f1d', '#a56b46'], hair = ['#17120f', '#2a1b14', '#3b2a22'], shirt = ['#2f6fed', '#c2553a', '#2f8f6b', '#7a4fc0', '#d79a2b', '#36454f'], wall = ['#dfe7ee', '#efe3d3', '#dcebe0', '#e9e0ee', '#f3ead9']
const face = (i) => { const k = skin[i % 4], h = hair[i % 3]; return '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" fill="' + wall[i % 5] + '"/>' + (i % 2 ? '<path d="M34 56c0-26 14-36 30-36s30 10 30 36v36H34z" fill="' + h + '"/>' : '') + '<path d="M18 128c2-26 20-36 46-36s44 10 46 36z" fill="' + shirt[i % 6] + '"/><path d="M53 78h22v16c0 6-22 6-22 0z" fill="' + k + '"/><ellipse cx="64" cy="58" rx="22" ry="27" fill="' + k + '"/><path d="M41 54c0-20 10-28 23-28s23 8 23 28c-6-12-14-15-23-15s-17 3-23 15z" fill="' + h + '"/><circle cx="56" cy="60" r="2.4" fill="#120c08"/><circle cx="72" cy="60" r="2.4" fill="#120c08"/><path d="M56 71c4 4 12 4 16 0" stroke="#120c08" stroke-width="2" fill="none" stroke-linecap="round"/></svg>' }
await part('photos', async () => {
  const c = await b.newPage({ viewport: { width: 128, height: 128 } }), rows = []
  for (const [i, email] of sql('now', "select email from members where status = 'active' order by name").split('\n').entries()) {
    if (i % 4 === 3) continue
    await c.setContent('<style>body{margin:0}</style>' + face(i)); rows.push({ email, photo: (await c.screenshot({ type: 'jpeg', quality: 80 })).toString('base64') })
  }
  console.log(execFileSync('npm', ['run', '-s', 'db:load-photos', '--', '--name', sql('now', 'select name from orgs'), '--apply'], { cwd: V.now.dir, input: JSON.stringify(rows), env: { ...process.env, DATABASE_URL: V.now.db } }).toString().trim())
  await c.close()
})

const owner = 'Paul Mwangi', FACES = '.main .avatar:has(img)'
const evening = sql('old', "select m.name || '|' || d.date from daily_rollups d join members m on m.id = d.member_id where d.date >= '" + last + "' and d.date < '" + sat + "' group by m.name, d.date order by sum(d.seconds) - sum(d.core_seconds) desc limit 1").split('|')
console.log('evening day', evening.join(' '))

await pic('01-firm', 'Firm', owner, '/overview?date=' + last, { h: 1000, old: { mark: ['text=Core hours>.stat'] }, now: { mark: ['.admin .avatar'] } })
await pic('02-people-report', 'People report', owner, '/people?date=' + last, { h: 1000, old: { mark: ['text=Core hours>th', 'text=Evenings>th'] }, now: { mark: [FACES] } })
await pic('03-person-day', "A person's day", owner, (v) => '/people/' + idOf(v, evening[0]) + '?range=day&date=' + evening[1], { h: 1000, old: { mark: ['text=Core hours>.stat', 'text=Outside core hours>.stat', '.strip .core', 'text=Dashed lines'] }, now: { mark: ['.header .avatar'] } })
await pic('04-person-name', "A person's page on a narrower window", owner, (v) => '/people/' + idOf(v, 'Grace Mukamana') + '?range=week&date=' + last, { w: 1024, h: 640, old: { mark: ['.header .title'] }, now: { mark: ['.header .title', '.person-range'] } })
await pic('05-attendance', 'Attendance and leave', owner, '/attendance', { h: 1100, old: { mark: ['.att-core', 'text=Doesn’t add up>.panel', 'text=Doesn’t add up>section', 'text=No activity', '.att-cell.none'] }, now: { mark: ['text=from Odoo>.app-row'] } })
await pic('06-approvals', 'Approvals', owner, '/timesheets?date=' + last, { h: 900, old: { mark: ['.approval-late', 'text=· due', '.notice'] }, now: { mark: ['text=less than tracked'] } })
await pic('07-my-week', 'My week', 'Grace Mukamana', '/my-week?date=' + last, { h: 1500, old: { mark: ['.week-sub'] }, now: { mark: ['text=Not entered:'] } })
const openMenu = async (p) => { await p.evaluate(() => document.querySelector('#rail-menu').showPopover()) }
await pic('08-profile-menu', 'Profile menu', owner, '/overview', { old: { act: openMenu }, now: { act: openMenu, mark: ['#rail-menu a[href="/how-it-works"]'] } })
await pic('09-clients', 'Clients', owner, '/clients', { h: 1000, old: { mark: ['.list-panel'] }, now: { mark: ['.clients-table', '.client-search', '.header a[href="/clients/check"]'] } })
await pic('10-client-project', "A client's project", owner, (v) => '/clients?project=' + sql(v, "select id from projects where code = 'LKB-ACC-26'"), { h: 1100, old: { mark: ['.list-panel'] }, now: { mark: ['.detail-back'] } })
await pic('11-edit-client', 'Editing a client', owner, '/clients', { h: 900, now: { act: (p) => p.getByRole('button', { name: 'Edit Lakeside Breweries' }).first().click(), mark: ['text=Teams>.field-label', 'text=Private>.settings-row'] } })
await pic('12-add-clients', 'Adding clients', owner, '/clients', { h: 900, now: { act: (p) => p.getByRole('button', { name: 'Add clients' }).click(), mark: [] } })
await pic('13-clients-from-claude', 'Clients from Claude, to check', owner, '/clients/check', { h: 600, now: { mark: [] } })
await pic('14-people', 'People', owner, '/directory', { h: 900, old: { mark: ['text=Clients>th'] }, now: { mark: ['.directory-list .search', 'text=Role>th', 'text=Weeks go to>th'] } })
const pick = async (p) => { await p.getByRole('button', { name: /Eric Nkurunziza/ }).first().click() }
await pic('15-person-details', 'People, one person open', owner, '/directory', { h: 900, old: { act: pick, mark: [] }, now: { act: pick, mark: ['.directory-detail .field-label', '.directory-detail .avatar'] } })
await pic('16-settings', 'Settings, Policy', owner, '/settings', { h: 1500, old: { mark: ['text=Core hours>.settings-row', 'text=Due>.settings-row'] }, now: { mark: ['text=Chat uses>.settings-row', '.settings-tabs a[href*="access"]', '.settings-tabs a[href*="claude"]'] } })
await pic('17-members', 'Settings, Members', owner, '/settings?tab=members', { h: 900, old: { mark: [] }, now: { mark: [FACES] } })
await pic('18-access', 'Settings, Access', owner, '/settings?tab=access', { h: 700, now: { mark: [] } })
await pic('19-access-one-person', 'Giving one person access', owner, '/settings?tab=access', { h: 1000, now: { mark: [], act: async (p) => { await p.locator('select.field').first().selectOption({ label: 'Noah Gasana' }); await p.getByLabel('What they see of Whole firm').selectOption('statistics') } } })
await part('noah', async () => { const p = await as('now', owner); await p.getByRole('button', { name: 'Save' }).click(); await p.waitForTimeout(2500); console.log('Noah', sql('now', "select role from members where name = 'Noah Gasana'"), sql('now', "select level from access_grants g join members m on m.id = g.member_id where m.name = 'Noah Gasana'")) })
await pic('20-odoo', 'Settings, Odoo', owner, '/settings?tab=odoo', { h: 900, old: { mark: [] }, now: { mark: ['text=Leave from Odoo>.settings-card'] } })
await pic('21-claude', 'Settings, Claude', owner, '/settings?tab=claude', { h: 600, now: { mark: [] } })
const client = readFileSync(V.now.dir + '/lib/data/claude.ts', 'utf8').match(/CLIENT_ID = "([^"]+)"/)?.[1] ?? ''
await pic('22-connect-claude', 'Connecting Claude', owner, '/oauth/authorize?' + new URLSearchParams({ client_id: client, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', response_type: 'code', code_challenge_method: 'S256', code_challenge: 'a'.repeat(43) }), { now: { mark: [] } })
const allMatched = (v) => async (p) => { sql(v, 'delete from daily_rollups where project_id is null'); sql(v, 'delete from blocks where project_id is null'); await p.reload({ waitUntil: 'networkidle' }); await p.addStyleTag({ content: HIDE }) }
await pic('27-reports', 'Reports, when all time has a client', owner, '/reports?date=' + last, { h: 1300, old: { mark: ['text=No client>.stat', 'text=No client', 'text=Nobody yet'], act: allMatched('old') }, now: { mark: [], act: allMatched('now') } })
const lead = 'Patrick Mugisha'
await pic('23-lead-approvals', "Approvals, for a function lead", lead, '/timesheets?date=' + last, { h: 800, old: { mark: ['text=· due'] }, now: { mark: ['a[href="/team"]'] } })
await pic('24-your-team-start', 'Your team, before a lead has made one', lead, '/team', { h: 500, now: { mark: [] } })
await pic('25-your-team', 'Your team', lead, '/team', { h: 900, now: { mark: [], act: async (p) => { await p.locator('input.field').fill('Year-end team'); await p.getByRole('button', { name: 'Make team' }).click(); await p.locator('[role=switch], .toggle').first().waitFor(); const t = p.locator('[role=switch], .toggle'); await t.nth(0).click(); await p.waitForTimeout(1500); await t.nth(2).click(); await p.waitForTimeout(1500) } } })
await pic('26-team-totals', 'Team totals, for someone with Statistics', 'Noah Gasana', '/totals?date=' + last, { h: 1100, now: { mark: [] } })
await part('operator', async () => console.log(execFileSync('npm', ['run', '-s', 'db:add-operator', '--', '--email', sql('now', "select email from members where name = 'Paul Mwangi'"), '--apply'], { cwd: V.now.dir, env: { ...process.env, DATABASE_URL: V.now.db } }).toString().trim()))
sql('now', "update operators set clerk_subject = 'dev:' || (select id from members where name = 'Paul Mwangi')")
await as('now', owner, true)
await pic('28-every-firm', 'Every firm, for Tonny only', owner, '/firms', { h: 420, now: { mark: [] } })
await pic('29-open-a-firm', 'Opening a firm', owner, '/firms', { h: 520, now: { mark: [], act: async (p) => { await p.getByRole('button', { name: /^Open / }).first().click(); await p.locator('[role=dialog] input, dialog input').first().fill('A question about last week') } } })
await part('visit', async () => { const p = await as('now', owner); await p.locator('[role=dialog], dialog').getByRole('button', { name: 'Open', exact: true }).click(); await p.waitForURL(/overview/) })
await pic('30-visit', 'Inside a firm as Daylens support', owner, '/overview', { h: 700, now: { mark: ['.visit-bar'] } })
await part('leave', async () => { const p = await as('now', owner); await p.getByRole('button', { name: 'Leave', exact: true }).click(); await p.waitForURL(/firms/); await as('now', owner, true) })
for (let i = 0; i < 7; i++) {
  let more = true
  await part('slide ' + (i + 1), async () => {
    const p = await as('now', owner)
    if (i === 0) await p.goto(V.now.url + '/how-it-works', { waitUntil: 'networkidle' })
    more = (await p.getByRole('button', { name: 'Continue', exact: true }).count()) > 0
    const key = '31-how-daylens-works-' + (i + 1); await p.addStyleTag({ content: HIDE })
    await snap('now', key, owner, null, { now: {} }); await join(key, 'How Daylens works, slide ' + (i + 1), ['now'], 1280)
    if (more) { await p.getByRole('button', { name: 'Continue', exact: true }).click(); await p.waitForTimeout(700) }
  })
  if (!more) break
}
// ---- the Firm page in a firm's first days, now only; this empties the invented firm, so it comes last
await part('newcomers', async () => sql('now', "with t as (select id, org_id from teams where name = 'Tax' limit 1), n as (insert into members (org_id, email, name, title, role, status) select org_id, x.e, x.n, 'Tax consultant', 'employee', 'active' from t, (values ('lina.okoth@kestrelvale.example', 'Lina Okoth'), ('marc.dubois@kestrelvale.example', 'Marc Dubois')) as x(e, n) returning id, org_id) insert into team_members (org_id, team_id, member_id) select n.org_id, t.id, n.id from n, t"))
await pic('32-not-started', "Firm, when some people haven't started", owner, '/overview?date=' + last, { h: 1250, now: { mark: ['.first-left'], act: async (p) => { await p.locator('.first-left summary').click(); await p.locator('.first-left').scrollIntoViewIfNeeded() } } })
await part('empty', async () => { sql('now', 'delete from blocks'); sql('now', 'delete from daily_rollups') })
await part('half', async () => sql('now', "delete from devices where member_id in (select id from members where name > 'K')"))
await pic('33-first-days-some', 'Firm in the first days: some have started', owner, '/overview', { h: 900, now: { mark: [] } })
await part('none', async () => sql('now', 'delete from devices'))
await pic('34-first-days-none', 'Firm in the first days: nobody has started', owner, '/overview', { h: 500, now: { mark: [] } })
await part('steps', async () => sql('now', "update orgs set setup = '{\"done\":[\"welcome\",\"firm\",\"clients\"]}'"))
await pic('35-first-days-setup', 'Firm in the first days: setup not finished', owner, '/overview', { h: 600, now: { mark: [] } })
await b.close()
console.log('failed parts', failed)
