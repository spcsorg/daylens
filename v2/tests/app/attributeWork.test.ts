import assert from 'node:assert/strict'
import { test } from 'node:test'
import { correctionExample, daySnapshot, type AttributionCorrection } from '../../app/main/attributeWork.ts'
import type { Span } from '../../app/reader/queries.ts'
import type { SyncConfig } from '../../app/shared/desktopSync.ts'
import type { DayView, HourRow } from '../../app/shared/types.ts'

const config: SyncConfig = {
  timeZone: 'UTC',
  clients: [
    { id: 'reed', name: 'Reed Bay', code: 'RB-21', aliases: ['Baylight'], domains: ['reed.example'], emailDomains: ['reedmail.example'] },
    { id: 'pine', name: 'Pine Works', code: 'PW-43', aliases: ['Pine'], domains: [], emailDomains: [] },
  ],
  projects: [
    { id: 'review', clientId: 'reed', name: 'Quarterly review', code: 'QR-11', keywords: ['margin study'] },
    { id: 'plan', clientId: 'reed', name: 'Annual plan', code: 'AP-44', keywords: [] },
    { id: 'retired', clientId: 'inactive', name: 'Old project', code: 'OLD-12', keywords: [] },
  ],
}
const start = Date.UTC(2031, 1, 10, 9)
const hour: HourRow = {
  start_ms: start, end_ms: start + 3_600_000, current: false, gap: null, recorded_until_ms: null, from_history: false,
  title: 'Generated title', summary: 'Generated details', edited: false,
  facts: { apps: [{ id: 'writer', name: 'Writer', ms: 90_000 }, { id: 'browser', name: 'Browser', ms: 0 }], titles: ['Baylight history visit'] },
}
const day: DayView = { date: '2031-02-10', today: '2031-02-11', total_ms: 90_000, first_day: null, hours: [hour] }
const span: Span = { s: start + 1000, e: start + 91_000, app_id: 'writer', app_name: 'Writer', title: null, url: null, site: null }

function block(changes: Partial<Span>, corrections: AttributionCorrection[] = []) {
  return daySnapshot(day, config, corrections, [{ ...span, ...changes }])[0]!
}

test('never takes the made-up project name as a sign of whose work it is', () => {
  const made = { ...config, projects: [...config.projects, { id: 'made', clientId: 'pine', name: 'Client work', code: 'PW-43-WORK', keywords: [] }] }
  const seen = (title: string) => daySnapshot(day, made, [], [{ ...span, title }])[0]!
  assert.equal(seen('Client work notes.docx').clientId, null)
  assert.equal(seen('Pine Works invoice.docx').clientId, 'pine')
})

test('identifies assigned clients and projects locally and sends only display fields', () => {
  const meeting = block({ app_name: 'Teams', title: 'Baylight meeting about QR-11 with editor@reedmail.example' })
  assert.deepEqual(meeting, {
    id: String(span.s), startMs: span.s, endMs: span.e, kind: 'work', app: 'Teams', label: 'Meeting', summary: null,
    clientId: 'reed', projectId: 'review', confidence: null, attribution: 'auto',
  })
  assert.equal(block({ title: 'RB-21 budget.xlsx' }).clientId, 'reed')
  assert.equal(block({ title: 'MARGIN study.pdf' }).projectId, 'review')
  assert.equal(block({ app_name: 'Pine Works' }).clientId, 'pine')
  const web = block({ site: 'Docs.Reed.example.', url: 'https://docs.reed.example/private', title: 'Proposal.docx' })
  assert.equal(web.clientId, 'reed')
  assert.doesNotMatch(JSON.stringify(web), /docs|proposal|private|example|generated|history/i)
  for (const app_name of ['/Apps/Editor', 'private.example', 'notes.pdf', 'notes.pdf ', 'notes.pdf\n', 'notes.pdf\u200b', 'notes.pdf\u0000', 'n'.repeat(600) + '.pdf']) assert.equal(block({ app_name }).app, null)
  for (const app_name of ['Windows PowerShell 5.1', 'Editor 2.10.3', 'Editor 5.1 (x64)']) assert.equal(block({ app_name }).app, app_name)
})

test('requires complete words and domain boundaries, and leaves conflicts unassigned', () => {
  assert.equal(block({ title: 'Meeting with editor@staff.reedmail.example' }).clientId, 'reed')
  for (const site of ['notreed.example', 'reed.example.other']) assert.equal(block({ site }).clientId, null)
  for (const title of ['editor@notreedmail.example', 'editor@reedmail.example.other', 'Baylighter', 'QR-110', 'Baylight and Pine', 'Pine QR-11', 'QR-11 AP-44', 'OLD-12']) {
    const result = block({ title })
    assert.equal(result.clientId, null, title)
    assert.equal(result.projectId, null, title)
  }
})

test('past corrections override matching evidence only within the current assignments', () => {
  const rule: AttributionCorrection = { match: 'title', value: 'Planning meeting', clientId: 'reed', projectId: 'plan' }
  const item = { title: 'PLANNING MEETING', app_name: 'Teams' }
  const result = block(item, [rule])
  assert.equal(result.projectId, 'plan')
  assert.equal(result.confidence, 1)
  assert.equal(block(item, [{ ...rule, clientId: 'pine' }]).clientId, null)
  assert.equal(block(item, [{ ...rule, projectId: 'retired' }]).projectId, null)
  assert.equal(block(item, [rule, { ...rule, match: 'app', value: 'Teams', projectId: 'review' }]).clientId, null)
  assert.equal(block({ site: 'hub.office.example' }, [{ ...rule, match: 'site', value: 'office.example' }]).projectId, 'plan')
})

test('an explicit edit wins across the hour and undo restores automatic attribution from the same spans', () => {
  const spans = [{ ...span, title: 'Pine Works' }, { ...span, s: start + 100_000, e: start + 120_000, site: 'reed.example' }]
  const changed = { ...hour, edited: true, title: 'Pine Works', summary: 'Client: Reed Bay · Project: Annual plan\nChecked the draft.' }
  const snapshot = (h: HourRow) => daySnapshot({ ...day, hours: [h] }, config, [], spans)
  const original = snapshot(hour)
  const corrected = snapshot(changed)
  assert.deepEqual(corrected.map((b) => b.id), original.map((b) => b.id))
  assert.deepEqual(corrected.map((b) => [b.clientId, b.projectId, b.confidence, b.attribution]), [['reed', 'plan', 1, 'corrected'], ['reed', 'plan', 1, 'corrected']])
  assert.deepEqual(snapshot({ ...changed, edited: false }), original)
  assert.deepEqual(original.map((b) => [b.clientId, b.confidence]), [['pine', null], ['reed', null]])
})

test('explicit client and project names must resolve uniquely within current assignments', () => {
  function match(summary: string, assignments = config) {
    const edited = { ...hour, title: 'Notes', edited: true, summary }
    const [b] = daySnapshot({ ...day, hours: [edited] }, assignments, [], [{ ...span, title: 'Baylight QR-11' }])
    return [b!.clientId, b!.projectId, b!.confidence]
  }
  const none = [null, null, null]
  assert.deepEqual(match('Client: Pine Works'), ['pine', null, 1])
  assert.deepEqual(match('Project: ANNUAL PLAN'), ['reed', 'plan', 1])
  assert.deepEqual(match('Reviewed a draft.\nProject: Quarterly review'), ['reed', 'review', null])
  for (const summary of ['Client: Baylight', 'Client: RB-21', 'Client: Pine', 'Project: margin study', 'Project: Old project',
    'Project: Annual plan meeting', 'Client: Pine Works · Project: Annual plan', 'Client: Reed Bay · Project:']) {
    assert.deepEqual(match(summary), none, summary)
  }
  const projects = [...config.projects, { ...config.projects[1]!, clientId: 'pine', id: 'pine-plan' }]
  assert.deepEqual(match('Project: Annual plan', { ...config, projects }), none)
  assert.deepEqual(match('Client: Pine Works · Project: Annual plan', { ...config, projects }), ['pine', 'pine-plan', 1])
  const clients = [...config.clients, { ...config.clients[0]!, name: 'REED BAY', id: 'duplicate' }]
  assert.deepEqual(match('Client: Reed Bay', { ...config, clients }), none)
  assert.deepEqual(match('Client: Pine Works · Project: Annual plan', { ...config, projects: [] }), ['pine', null, 1])
  assert.deepEqual(match('Client: Pine Works', { ...config, clients: config.clients.slice(0, 1) }), none)
})

test('a client named in a personal app or site stays here until the person says it was work', () => {
  for (const app_name of ['WhatsApp', '\u200eWhatsApp', 'WhatsApp.exe', 'Messages', 'TV', 'Photos', 'Music', 'Spotify', 'Telegram', 'VLC media player', 'Windows Media Player', 'Media Player']) assert.equal(block({ app_name, title: 'Reed Bay tasting tour' }).clientId, null, app_name)
  for (const site of ['web.whatsapp.com', 'www.youtube.com', 'm.youtube.com', 'www.linkedin.com', 'www.indeed.com', 'rw.indeed.com', 'www.jobinrwanda.com', 'jobs.example']) assert.equal(block({ app_name: 'Google Chrome', title: 'Accountant at Reed Bay', site }).clientId, null, site)
  for (const site of ['jobsheets.example', 'netbox.com', 'portal.example']) assert.equal(block({ app_name: 'Google Chrome', title: 'Accountant at Reed Bay', site }).clientId, 'reed', site)
  for (const app_name of ['Slack', 'Microsoft Teams', 'Mail', 'Writer']) assert.equal(block({ app_name, title: 'Reed Bay' }).clientId, 'reed', app_name)
  const chat = { ...span, app_name: 'WhatsApp', title: 'Reed Bay tasting tour' }
  const said = (title: string, summary: string) => daySnapshot({ ...day, hours: [{ ...hour, edited: true, title, summary }] }, config, [], [chat])[0]!.clientId
  assert.equal(said('Reed Bay year end', ''), 'reed')
  assert.equal(said('Chat', 'Client: Reed Bay'), 'reed')
  assert.equal(said('Saturday', 'With friends'), null)
})

test('a client written on an hour covers what matches by itself, never something else in it', () => {
  const at = (minute: number) => start + minute * 60_000
  const book = { ...span, s: at(0), e: at(20), title: 'Reed Bay stock.xlsx' }
  const clinic = { ...span, s: at(20), e: at(30), app_id: 'mail', app_name: 'Mail', title: 'Clinic results' }
  const seen = (title: string, summary: string, spans: Span[]) => daySnapshot({ ...day, hours: [{ ...hour, edited: true, title, summary }] }, config, [], spans).map((b) => [b.app, b.label, b.summary, b.clientId, b.attribution])
  for (const [title, summary, how] of [['Reed Bay stock count', 'Then the clinic', 'auto'], ['Notes', 'Client: Reed Bay', 'corrected']] as const) {
    assert.deepEqual(seen(title, summary, [book, clinic]), [['Writer', 'App activity', null, 'reed', how], ['Mail', 'Email', null, null, null]])
    assert.deepEqual(seen(title, summary, [clinic]), [['Mail', 'Email', null, 'reed', how]], 'they named the one thing in it')
  }
  assert.equal(seen('Reed Bay stock count', '', [{ ...book, title: 'Book1.xlsx' }, clinic]).some((b) => b[3]), false)
})

test('keeps real foreground boundaries across gaps and counts overlapping spans only once', () => {
  const pieces = [{ ...span, s: start + 80_000 }, { ...span, e: start + 20_000 }, { ...span, s: start + 15_000, e: start + 31_000 }]
  const rows = daySnapshot(day, config, [], pieces)
  assert.deepEqual(rows.map((b) => [b.startMs - start, b.endMs - start]), [[1000, 31_000], [80_000, 91_000]])
  const changed = { ...hour, edited: true, title: 'Annual plan', summary: 'Reviewed the draft.' }
  const edited = daySnapshot({ ...day, hours: [changed] }, config, [], pieces)
  assert.deepEqual(edited.map((b) => b.id), rows.map((b) => b.id))
  assert.deepEqual([edited[0]!.label, edited[0]!.summary], ['App activity', null], 'what they wrote stays here')
  const titled = pieces.map((x) => ({ ...x, title: 'Draft.docx' }))
  assert.equal(daySnapshot({ ...day, hours: [changed] }, config, [], titled)[0]!.projectId, 'plan')
  assert.deepEqual(daySnapshot(day, config, [], []), [])
})

test('hourly totals never fill gaps, turn visits into work or count time after a pause', () => {
  const [row] = daySnapshot(day, config)
  assert.equal(row!.endMs - row!.startMs, 90_000)
  assert.equal(row!.clientId, null)
  for (const change of [{ from_history: true }, { gap: 'paused' as const }, { facts: { apps: [], titles: ['Annual plan'] } }]) {
    assert.deepEqual(daySnapshot({ ...day, hours: [{ ...hour, ...change }] }, config), [])
  }
  const paused = { ...day, hours: [{ ...hour, current: true, recorded_until_ms: start + 34_500 }] }
  assert.equal(daySnapshot(paused, config, [], [span])[0]!.endMs, start + 34_500)
})

test('a named client or unique project code disambiguates a shared service without ignoring conflicting evidence', () => {
  const common = { ...config.projects[0]!, id: 'pine-review', clientId: 'pine', code: 'PR-51' }
  const both = { ...config, projects: [...config.projects, common] }
  const decide = (title: string) => daySnapshot(day, both, [], [{ ...span, title }])[0]!
  assert.equal(decide('Pine Works quarterly review.docx').projectId, 'pine-review')
  assert.equal(decide('Quarterly review QR-11').projectId, 'review')
  assert.equal(decide('Quarterly review').clientId, null)
  assert.equal(decide('Pine Works quarterly review QR-11').clientId, null)
  assert.equal(decide('Baylight + Pine quarterly review').clientId, null)
})

test('a repeated template never establishes a client and conflicting or stale edits cannot fill the project', () => {
  const summary = 'Client: Reed Bay · Project: Annual plan'
  const past = (title: string) => [1, 2].map(i => correctionExample(config, summary, [{ ...span, title }], start - i * 3_600_000)!)
  for (const title of ['Balance sheet.xlsx', 'Steering committee call', 'Budget.docx']) {
    assert.equal(block({ title }, past(title)).clientId, null)
  }
  assert.equal(block({ title: 'Pine template' }, past('Pine template')).projectId, null)
  const title = 'Baylight estimates'
  const rules = past(title)
  assert.equal(block({ title }).projectId, null)
  assert.equal(block({ title }, rules.slice(0, 1)).projectId, null)
  assert.equal(block({ title }, rules).projectId, 'plan')
  assert.equal(block({ title }, [...rules, { ...rules[0]!, projectId: 'review' }]).projectId, null)
  assert.equal(block({ title }, rules.map(r => ({ ...r, projectId: 'retired' }))).projectId, null)
  assert.equal(correctionExample(config, summary, [{ ...span, title }, { ...span, title: 'Anything else' }], start), undefined)
})

test('says whether the person, the matcher or nothing attributed each block', () => {
  const edit = (summary: string) => daySnapshot({ ...day, hours: [{ ...hour, edited: true, title: 'Notes', summary }] }, config, [], [{ ...span, title: 'Baylight QR-11' }])[0]!
  assert.equal(block({ title: 'RB-21 budget.xlsx' }).attribution, 'auto')
  assert.equal(block({ title: 'MARGIN study.pdf' }).attribution, 'auto')
  assert.equal(block({ title: 'Unrelated notes' }).attribution, null)
  assert.equal(block({ title: 'Baylight and Pine' }).attribution, null)
  assert.equal(daySnapshot(day, config)[0]!.attribution, null)
  const summary = 'Client: Reed Bay · Project: Annual plan'
  const title = 'Baylight estimates'
  const past = [1, 2].map(i => correctionExample(config, summary, [{ ...span, title }], start - i * 3_600_000)!)
  assert.deepEqual([block({ title }, past).projectId, block({ title }, past).attribution], ['plan', 'auto'])
  assert.deepEqual([edit('Client: Pine Works').clientId, edit('Client: Pine Works').attribution], ['pine', 'corrected'])
  assert.equal(edit('Project: Annual plan').attribution, 'corrected')
  for (const unresolved of ['Client: Nobody', 'Project: Old project', 'Client: Reed Bay · Project:']) {
    const b = edit(unresolved)
    assert.deepEqual([b.clientId, b.projectId, b.attribution], [null, null, 'corrected'], unresolved)
  }
  assert.deepEqual([edit('Reviewed a draft.').clientId, edit('Reviewed a draft.').attribution], ['reed', 'auto'])
})

test('a late catalog suppresses work in an excluded app only for the time the policy covered', () => {
  const appRules = [{ name: 'WRITER.EXE', from: span.s, to: span.e }]
  const work = daySnapshot(day, { ...config, appRules }, [], [span, { ...span, s: span.e, e: span.e + 1000 }])
  assert.deepEqual(work.map((b) => [b.startMs, b.endMs]), [[span.e, span.e + 1000]])
})

test('offline work spanning a temporary rule keeps the minutes on both sides and withholds mixed notes', () => {
  const appRules = [{ name: 'Writer', from: span.s + 1000, to: span.e - 1000 }]
  const edited = { ...day, hours: [{ ...hour, edited: true, summary: 'Private detail' }] }
  const work = daySnapshot(edited, { ...config, appRules }, [], [span])
  assert.deepEqual(work.map((b) => [b.startMs, b.endMs, b.summary]), [
    [span.s, span.s + 1000, null], [span.e - 1000, span.e, null],
  ])
})

test('a project named in plain words never says whose work it is without its client', () => {
  const names = ['Tax Compliance Services', 'Payroll Support', 'Value Added Tax compliance, Withholding tax compliance + 2 more · S00335']
  const plain = { ...config, projects: names.map((name, i) => ({ id: 'p' + i, clientId: i ? 'reed' : 'pine', name, code: 'S0033' + i, keywords: [] })) }
  const seen = (title: string) => daySnapshot(day, plain, [], [{ ...span, title }])[0]!
  for (const title of ['Tax compliance services for landlords', 'Payroll support forum', names[2]!]) assert.deepEqual([seen(title).clientId, seen(title).projectId], [null, null], title)
  assert.equal(seen('Pine Works tax compliance services.docx').projectId, 'p0')
})

test('everyday words in a private title never reach the firm on a project alone', () => {
  const firm: SyncConfig = { ...config, projects: [
    { id: 'internal', clientId: 'pine', name: 'Internal', code: 'PW-INTERNAL', keywords: ['Payroll', 'board pack', 'year-end', 'FY26'] },
    { id: 'audit', clientId: 'reed', name: 'Annual audit', code: 'AUDIT', keywords: [] },
  ] }
  const seen = (title: string, corrections: AttributionCorrection[] = [], h = hour) => {
    const [b] = daySnapshot({ ...day, hours: [h] }, firm, corrections, [{ ...span, title }])
    return [b!.clientId, b!.projectId]
  }
  for (const title of ['Internal Affairs trailer', 'Payroll song lyrics', 'How to survive an annual audit', 'Audit comedy sketch', 'Year-end party photos', 'FY26 football kits', 'Payroll December.xlsx'])
    assert.deepEqual(seen(title), [null, null], title)
  assert.deepEqual(seen('Pine payroll December.xlsx'), ['pine', 'internal'])
  assert.deepEqual(seen('Reed Bay annual audit.docx'), ['reed', 'audit'])
  assert.deepEqual(seen('PW-INTERNAL notes'), ['pine', 'internal'])
  assert.deepEqual(seen('Board pack v2.pptx'), ['pine', 'internal'], 'a keyword of several words was chosen for this')
  assert.deepEqual(seen('Notes', [], { ...hour, edited: true, title: 'Annual audit', summary: 'Checked the draft.' }), ['reed', 'audit'], 'they wrote it themselves')

  const corrected = (projectId: string): AttributionCorrection => ({ match: 'title', value: 'payroll december.xlsx', clientId: 'pine', projectId, source: { appId: 'writer', site: '', after: start } })
  assert.deepEqual(seen('Payroll December.xlsx', [corrected('internal'), corrected('internal')]), ['pine', 'internal'])
  assert.deepEqual(seen('Payroll December.xlsx', [corrected('internal')]), [null, null])
  const clientOnly = { ...corrected('internal'), projectId: null }
  assert.deepEqual(seen('Payroll December.xlsx', [clientOnly, clientOnly]), ['pine', null])
})

test('clean work respects a correction, learns from two prior edits and never learns private windows', () => {
  const clean: SyncConfig = { ...config, cleanHours: true }
  const work = { ...span, app_id: 'excel.exe', title: 'Reed Bay quarterly review' }
  const summary = 'Client: Reed Bay · Project: Annual plan'
  const changed = { ...day, hours: [{ ...hour, edited: true, summary }] }
  const first = correctionExample(clean, summary, [work], start - 7200000)!
  const second = correctionExample(clean, summary, [work], start - 3600000)!
  const future = correctionExample(clean, summary, [work], start + 3600000)!
  const project = (...examples: AttributionCorrection[]) => daySnapshot(day, clean, examples, [work])[0]!.projectId
  assert.equal(project(first, future), 'review')
  assert.equal(project(first, second), 'plan')
  const [explicit] = daySnapshot(changed, clean, [], [work])
  assert.equal(explicit!.attribution, 'corrected')
  assert.equal(explicit!.projectId, 'plan')
  const secret = { ...work, url: 'https://desk.example/telehealth' }
  assert.equal(correctionExample(clean, summary, [secret], start), undefined)
  assert.deepEqual(daySnapshot(changed, clean, [first, second], [secret]), [])
  const longer = { ...work, e: start + 181000 }
  const overlap = { ...secret, s: start + 61000, e: start + 121000 }
  const publicParts = daySnapshot(changed, clean, [], [longer, overlap])
  assert.deepEqual(publicParts.map(b => [b.groupStartMs, b.endMs, b.projectId]),
    [[work.s, overlap.s, 'review'], [overlap.e, longer.e, 'review']])
})

test('only two agreeing projects around a continuous named task resolve its middle', () => {
  const clean: SyncConfig = { ...config, cleanHours: true }
  const piece = (i: number, title: string) => ({ ...span, s: start + i * 120000, e: start + (i + 1) * 120000, title, app_id: 'excel.exe' })
  const a = piece(0, 'Reed Bay annual plan invoices')
  const b = piece(1, 'Reed Bay invoices')
  const c = piece(2, a.title)
  const run = (middle: Span, last: Span, cuts: {startMs: number; until: number}[] = []) => {
    const spans = [a, middle, last]
    return daySnapshot(day, clean, [], spans, undefined, spans, cuts)
  }
  assert.deepEqual(run(b, c).map(x => [x.startMs, x.endMs, x.projectId]), [[a.s, c.e, 'plan']])
  for (const items of [run(b, piece(2, 'Reed Bay quarterly review invoices')),
    run(piece(1, 'Pine Works invoices'), c), run(piece(1, 'Reed Bay payroll'), c),
    run(b, c, [{ startMs: b.s, until: b.s + 1000 }]), run(b, { ...c, s: c.s + 121000, e: c.e + 121000 })])
    assert.ok(items.some(x => x.startMs >= b.s && x.startMs < b.e && !x.projectId))
  assert.ok(run(piece(1, 'Reed Bay doctor invoices'), c).every(x => x.startMs >= c.s || x.endMs <= a.e))
})

test('a mixed hour edit only corrects windows naming the chosen client', () => {
  const clean: SyncConfig = { ...config, cleanHours: true }
  const edited = { ...hour, summary: 'Client: Reed Bay · Project: Annual plan', edited: true }
  const work = { ...span, app_id: 'excel.exe', title: 'Reed Bay invoices' }
  const other = { ...work, s: work.e, e: work.e + 90000, title: 'Pine Works invoices' }
  const blocks = daySnapshot({ ...day, hours: [edited] }, clean, [], [work, other])
  assert.deepEqual(blocks.map(b => [b.clientId, b.projectId, b.attribution]), [
    ['reed', 'plan', 'corrected'], ['pine', null, 'auto'],
  ])
})
