// The firm's blocks and the week's draft: matching, segmentation, quarter hours and the person's own changes.
process.env.TZ = 'Etc/GMT+5'

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { OrgProject, OrgSpans } from '../../app/shared/org.ts'
import { applyEdit, boundaries, dateIn, draftBlocks, draftWeek, learnedKey, matcher, midnightIn, noEdits, withEdits } from '../../app/main/org/blocks.ts'

const H = 3_600_000
const MIN = 60_000
const T0 = 1_792_130_400_000 // an hour boundary in Etc/GMT+5
const TZ = 'Etc/GMT+5'

const client = (code: string, name: string, extra: Partial<OrgProject['client']> = {}): OrgProject['client'] => ({ id: `c-${code}`, code, name, aliases: [], domains: [], emailDomains: [], ...extra })
const project = (id: string, code: string, name: string, c: OrgProject['client'], keywords: string[] = [], billable = true): OrgProject => ({ id, code, name, billable, keywords, client: c })

const LKB = client('LKB', 'Lakeside Breweries', { aliases: ['Lakeside'], domains: ['lakesidebrew.example'], emailDomains: ['lakesidebrew.example'] })
const NYT = client('NYT', 'Nyota Telecom', { aliases: ['Nyota'], domains: ['nyotatel.example'] })
const KV = client('KV', 'Kestrel & Vale (internal)')
const AUDIT = project('p-audit', 'LKB-AUD-26', 'FY2026 statutory audit', LKB, ['stock count', 'revenue testing'])
const VAT = project('p-vat', 'NYT-TAX-Q4', 'Q4 VAT and withholding returns', NYT, ['VAT', 'withholding'])
const ADMIN = project('p-admin', 'KV-ADM', 'Firm admin', KV, ['timesheet'], false)
const PROJECTS = [AUDIT, VAT, ADMIN]

const span = (s: number, e: number, app: string, title: string | null, site: string | null = null) => ({ s, e, app_id: app, app: app, title, site })
const input = (spans: OrgSpans['spans'], hours: OrgSpans['hours'] = []): OrgSpans => ({ spans, hours, cutoff_ms: null })
const opts = (o: Partial<Parameters<typeof draftBlocks>[1]> = {}) => ({ projects: PROJECTS, picks: [], learned: {}, timeZone: TZ, titles: 'full' as const, from: T0 - 12 * H, to: T0 + 12 * H, ...o })
const all = (input_: OrgSpans, o: Parameters<typeof opts> = {}) => [...draftBlocks(input_, opts(o)).values()].flat()

test('a keyword, a project code, a client alias and a site each put the time on the project, with the evidence named', () => {
  const m = matcher(PROJECTS, {})
  for (const [title, site, id, evidence] of [
    ['Stock count reconciliation FY26.xlsx', null, 'p-audit', 'keyword:stock count'],
    ['LKB-AUD-26 tie-out', null, 'p-audit', 'code:LKB-AUD-26'],
    ['Lakeside board pack', null, 'p-audit', 'client:Lakeside'],
    ['Q4 VAT return', null, 'p-vat', 'keyword:VAT'],
    ['Anything at all', 'www.lakesidebrew.example', 'p-audit', 'domain:lakesidebrew.example'],
    ['Vendor note', 'mail.nyotatel.example', 'p-vat', 'domain:nyotatel.example'],
  ] as const) {
    const got = m(span(T0, T0 + MIN, 'com.example.excel', title, site))
    assert.equal(got.project, id, title)
    assert.ok(got.evidence.includes(evidence), `${title}: ${got.evidence}`)
  }
})

test('a client code matches only written in capitals, so an ordinary word never names a client', () => {
  const m = matcher(PROJECTS, {})
  assert.equal(m(span(T0, T0 + MIN, 'a', 'VAT Q4 close', null)).project, 'p-vat')
  const lower = m(span(T0, T0 + MIN, 'a', 'notes on vat rules', null))
  assert.equal(lower.project, 'p-vat', 'the keyword VAT is case-insensitive')
  // "Nyt" is Danish for "new": only capitals name the client.
  assert.equal(m(span(T0, T0 + MIN, 'a', 'Nytår plans.docx', null)).project, null)
  assert.equal(m(span(T0, T0 + MIN, 'a', 'NYT proposal.docx', null)).project, 'p-vat')
})

test('close guesses stay unplaced, best first in the candidates', () => {
  const m = matcher(PROJECTS, {})
  const got = m(span(T0, T0 + MIN, 'a', 'Lakeside VAT review', null))
  assert.equal(got.project, null)
  const ranked = [...got.scores].sort((a, b) => b[1] - a[1])
  assert.ok(ranked.length >= 2)
})

test('a pick and a taught title win over every guess', () => {
  const drafts = all(input([span(T0, T0 + 20 * MIN, 'com.example.mail', 'Weekly roundup', null)]), {
    picks: [{ from: T0 - H, to: T0 + H, project: 'p-admin' }],
  })
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0]!.project, 'p-admin')
  assert.deepEqual(drafts[0]!.evidence, ['picked'])
  assert.equal(drafts[0]!.confidence, 1)
  const learned = matcher(PROJECTS, { [learnedKey('com.example.mail', 'Weekly roundup')]: 'p-vat' })
  assert.equal(learned(span(T0, T0 + MIN, 'com.example.mail', 'Weekly roundup', null)).project, 'p-vat')
})

test('one stretch of work merges over a short gap and ends at a long one', () => {
  const spans = [
    span(T0, T0 + 20 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx'),
    span(T0 + 24 * MIN, T0 + 40 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx'),
    span(T0 + 47 * MIN, T0 + 55 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx'),
  ]
  const drafts = all(input(spans))
  assert.deepEqual(
    drafts.map((d) => [d.start - T0, d.end - T0]),
    [
      [0, 40 * MIN],
      [47 * MIN, 55 * MIN],
    ],
  )
  assert.equal(drafts[0]!.project, 'p-audit')
})

test('a moment in an unrecognised app inside a stretch counts for its project', () => {
  const spans = [span(T0, T0 + 20 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx'), span(T0 + 20 * MIN, T0 + 23 * MIN, 'chat', 'Lunch?', null), span(T0 + 23 * MIN, T0 + 40 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx')]
  const drafts = all(input(spans))
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0]!.end - drafts[0]!.start, 40 * MIN)
  assert.equal(drafts[0]!.project, 'p-audit')
})

test('no block crosses a local hour or the firm’s midnight', () => {
  const spans = [span(T0 + 50 * MIN, T0 + 70 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx')]
  const bySeg = draftBlocks(input(spans), opts())
  assert.equal(bySeg.size, 2)
  assert.deepEqual(
    [...bySeg.values()].flat().map((d) => [d.start - T0, d.end - T0]),
    [
      [50 * MIN, H],
      [H, 70 * MIN],
    ],
  )
  // The firm's midnight in its own zone cuts the day even when the local clock is elsewhere.
  const utcMidnight = T0 + 5 * H // midnight UTC is 7 PM in Etc/GMT+5
  const across = draftBlocks(input([span(utcMidnight - 30 * MIN, utcMidnight + 30 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx')]), opts({ timeZone: 'UTC' }))
  assert.equal(across.size, 2)
})

test('the hour’s written title names its longest block, and only that block carries the summary', () => {
  const spans = [span(T0 + 5 * MIN, T0 + 15 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx'), span(T0 + 20 * MIN, T0 + 50 * MIN, 'excel', 'Q4 VAT return')]
  const drafts = all(input(spans, [{ start_ms: T0, title: 'Counted stock for Lakeside', summary: 'Reconciled the FY26 stock count.' }]))
  assert.equal(drafts.length, 2)
  const [short, long] = drafts
  assert.equal(short!.project, 'p-audit')
  assert.equal(short!.label, 'excel')
  assert.equal(short!.summary, null)
  assert.equal(long!.label, 'Counted stock for Lakeside')
  assert.equal(long!.summary, 'Reconciled the FY26 stock count.')
})

test('minimised sharing sends no window titles', () => {
  const drafts = all(input([span(T0, T0 + 20 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx')]), { titles: 'minimised' })
  assert.equal(drafts[0]!.title, null)
  assert.equal(drafts[0]!.app, 'excel')
  assert.equal(drafts[0]!.project, 'p-audit', 'matching still uses the title on this computer')
})

test('the week is drafted in quarter hours by project and day, with the unplaced time asked about', () => {
  const monday = midnightIn(TZ, '2026-10-12')
  const spans = [
    span(monday + 9 * H, monday + 9 * H + 63 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx'),
    span(monday + 14 * H, monday + 14 * H + 10 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx'),
    span(monday + 11 * H, monday + 11 * H + 40 * MIN, 'browser', 'Vendor onboarding portal', 'nyotatel.example'),
    span(monday + 16 * H, monday + 16 * H + 25 * MIN, 'chat', 'Weekend plans', null),
    span(monday + 16 * H + 26 * MIN, monday + 16 * H + 27 * MIN, 'chat', 'Weekend plans again', null),
  ]
  const written = [{ start_ms: monday + 9 * H, title: 'Counted stock for Lakeside', summary: null }]
  const { lines, needs, stretches } = draftWeek(all(input(spans, written), { from: monday - H, to: monday + 7 * 24 * H }), { timeZone: TZ, projects: PROJECTS })
  const audit = lines.find((l) => l.projectId === 'p-audit')!
  assert.deepEqual(audit.hours, { '2026-10-12': 1.25 })
  assert.equal(lines.find((l) => l.projectId === 'p-vat')!.hours['2026-10-12'], 0.75)
  assert.ok(audit.description.includes('Counted stock for Lakeside'), audit.description)
  assert.deepEqual(needs, { '2026-10-12': 0.5 })
  assert.equal(stretches.length, 1)
  assert.equal(stretches[0]!.ms, 26 * MIN)
  assert.equal(stretches[0]!.date, '2026-10-12')
})

test('time under a quarter hour in a day rounds away rather than claiming an hour not worked', () => {
  const monday = midnightIn(TZ, '2026-10-12')
  const spans = [span(monday + 9 * H, monday + 9 * H + 6 * MIN, 'excel', 'Stock count reconciliation FY26.xlsx')]
  const { lines } = draftWeek(all(input(spans), { from: monday - H, to: monday + 7 * 24 * H }), { timeZone: TZ, projects: PROJECTS })
  assert.equal(lines.length, 0)
})

test('the person’s edits win: hours, descriptions and projects added or removed by hand', () => {
  const drafted = [
    { projectId: 'p-audit', description: 'Stock count', hours: { '2026-10-12': 4 } },
    { projectId: 'p-vat', description: '', hours: { '2026-10-13': 2 } },
  ]
  let e = noEdits()
  e = applyEdit(e, { kind: 'cell', projectId: 'p-audit', date: '2026-10-12', hours: 5.25 })
  e = applyEdit(e, { kind: 'description', projectId: 'p-vat', text: 'Filed the Q4 return' })
  e = applyEdit(e, { kind: 'add', projectId: 'p-admin' })
  e = applyEdit(e, { kind: 'cell', projectId: 'p-admin', date: '2026-10-14', hours: 1 })
  e = applyEdit(e, { kind: 'remove', projectId: 'p-audit' })
  const out = withEdits(drafted, e)
  assert.equal(out.find((l) => l.projectId === 'p-audit'), undefined)
  assert.equal(out.find((l) => l.projectId === 'p-vat')!.description, 'Filed the Q4 return')
  assert.deepEqual(out.find((l) => l.projectId === 'p-admin')!.hours, { '2026-10-14': 1 })
  // Removing a project drops its by-hand hours too; adding it back starts clean.
  e = applyEdit(e, { kind: 'add', projectId: 'p-audit' })
  assert.deepEqual(withEdits(drafted, e).find((l) => l.projectId === 'p-audit')!.hours, { '2026-10-12': 4 })
})

test('a day in the firm’s zone is 23 or 25 hours when the clocks change', () => {
  const ny = 'America/New_York'
  assert.equal(midnightIn(ny, '2026-11-02') - midnightIn(ny, '2026-11-01'), 25 * H)
  assert.equal(midnightIn(ny, '2026-03-09') - midnightIn(ny, '2026-03-08'), 23 * H)
  assert.equal(midnightIn(ny, '2026-10-13') - midnightIn(ny, '2026-10-12'), 24 * H)
  assert.equal(dateIn(ny, midnightIn(ny, '2026-11-01') + H), '2026-11-01')
  // Boundaries hold the local hour starts and the zone's midnights.
  const b = boundaries(T0, T0 + 26 * H, ny)
  assert.ok(b.every((t, i) => i === 0 || t > b[i - 1]!))
})
