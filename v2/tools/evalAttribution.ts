// Run with node tools/evalAttribution.ts. Only invented foreground intervals and explicit employee edits enter SQLite.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SyncQueue } from '../app/main/syncQueue.ts'
import { Reader } from '../app/reader/queries.ts'
import { ReaderSync } from '../app/reader/sync.ts'
import type { SyncConfig } from '../app/shared/desktopSync.ts'
import { HOUR, MIN, rig } from '../tests/storage/support.ts'

process.env.TZ = 'UTC'
const seed = 710413
let state = seed
const next = (n: number) => Math.floor((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32 * n)
const choose = <T>(items: T[]) => items[next(items.length)]!
const start = Date.UTC(2032, 0, 5, 8)
const days = 20
const holdout = 10
const staff = 40
const windows = ['Excel', 'Word', 'Teams']
const files = ['North gate schedule.xlsx', 'Options memorandum.docx', 'Steering committee call']
const clients = ['Cobalt Mill', 'Mauve Foods', 'Hearth Valley', 'Emerald Pier', 'Rosewater Glass', 'Ridge Farm',
  'Lark Tools', 'Bell Paper', 'Finch Grove', 'Copper Tile', 'Hollow Tide', 'Amber Crane'].map((name, i) => {
  const id = 'c' + i
  return { id, name, code: 'CF-' + (200 + i), aliases: [name.split(' ')[0]!], domains: [id + '.example'], emailDomains: [id + '.example'] }
})
type Truth = { day: number; s: number; e: number; app: string; kind: string; client: string | null; project: string | null; fresh: boolean }
const hash = createHash('sha256')
let requests = 0
globalThis.fetch = async () => { requests++; throw new Error('Attribution must be local') }

function firm(person: number) {
  const count = 3 + next(4)
  const portfolio = Array.from({ length: count + 2 }, (_, i) => clients[(person + i * 5) % clients.length]!)
  const projects = portfolio.flatMap(c => ['Annual audit', 'Tax review'].map((name, i) => ({
    id: c.id + '-' + i, clientId: c.id, name, code: 'ENG-' + (1000 + clients.indexOf(c) * 2 + i), keywords: [],
  })))
  const config = { clients: portfolio, projects, timeZone: 'UTC' }
  const prior = projects.slice(0, count * 2)
  const recurring = windows.map((_, i) => prior[2 * i + next(2)]!)
  const intervals: { s: number; e: number; app: string; title: string | null }[] = []
  const edits: { s: number; summary: string }[] = []
  const truth: Truth[] = []
  for (let day = 0; day < days; day++) {
    const jobs = day < holdout ? prior : projects
    const workday = start + (day + 2 * Math.floor(day / 5)) * 24 * HOUR
    for (let hour = 0; hour < 8; hour++) {
      const from = workday + (hour + Number(hour >= 4)) * HOUR
      const lesson = day < 6 && hour === (person + day) % 8 ? day % 3 : null
      const n = lesson !== null ? 1 : 1 + next(3)
      let s = from
      for (let i = 0; i < n; i++) {
        const e = s + (Math.floor(60 / n) - next(5)) * MIN
        const index = lesson ?? next(windows.length)
        const app = windows[index]!
        const signal = lesson !== null ? 0 : next(100)
        const other = choose(jobs)
        // Reused templates sometimes move to another engagement without a visible change.
        const job = signal < 18 && (lesson !== null || next(10) !== 0) ? recurring[index]! : other
        const c = portfolio.find(c => c.id === job.clientId)!
        const second = portfolio[(portfolio.indexOf(c) + 1) % (jobs.length / 2)]!
        const suffix = ['reconciliation.xlsx', 'letter.docx', 'meeting'][index]!
        const [kind, title]: [string, string | null] =
          signal < 18 ? ['recurring', files[index]!] :
          signal < 41 ? ['shared service', c.name + ' ' + job.name + ' ' + suffix] :
          signal < 54 ? ['project code', job.code + ' ' + suffix] :
          signal < 64 ? ['alias', c.aliases[0] + ' ' + suffix] :
          signal < 71 ? ['email', 'review with desk@' + c.id + '.example'] :
          signal < 80 ? ['conflict', c.name + ' / ' + second.name + ' ' + suffix] :
          signal < 89 ? ['missing', next(2) ? null : suffix] :
          signal < 93 ? ['stale template', second.name + ' ' + suffix] :
          ['internal', 'Staff training ' + suffix]
        intervals.push({ s, e, app, title })
        if (lesson !== null) edits.push({ s, summary: 'Client: ' + c.name + ' · Project: ' + job.name })
        if (day >= holdout) truth.push({ day, s, e, app, kind, client: kind === 'internal' ? null : c.id,
          project: kind === 'internal' ? null : job.id, fresh: kind !== 'internal' && !prior.includes(job) })
        s = e
      }
    }
  }
  hash.update(JSON.stringify({ config, intervals, edits, truth }))
  return { config, intervals, edits, truth }
}

const totals = () => ({ minutes: 0, internal: 0, clientMinutes: 0, assigned: 0, correct: 0, wrong: 0, projectAssigned: 0, projectCorrect: 0 })
type Totals = ReturnType<typeof totals>
function score(t: Totals, expected: Truth, client: string | null, project: string | null, minutes: number) {
  t.minutes += minutes
  if (expected.client) t.clientMinutes += minutes
  else t.internal += minutes
  if (client) {
    t.assigned += minutes
    if (expected.client === client) t.correct += minutes
    else t.wrong += minutes
  }
  if (project) {
    t.projectAssigned += minutes
    if (expected.project === project) t.projectCorrect += minutes
  }
}

const results = [false, true].map(withEdits => ({ withEdits, overall: totals(), breakdown: {} as Record<string, Totals>, daily: [] as Totals[] }))
for (let person = 0; person < staff; person++) {
  const { config, intervals, edits, truth } = firm(person)
  const r = rig()
  try {
    const db = r.storage.db
    const add = db.prepare("INSERT INTO intervals (obs_id,start_wall_ms,end_wall_ms,tz_offset_min,app_id,app_name,title,title_state) VALUES (?,?,?,0,?,?,?,'ok')")
    db.transaction(() => intervals.forEach(({ s, e, app, title }, i) => add.run(i + 1, s, e, 'app.' + app, app, title)))()
    for (const run of results) {
      if (run.withEdits) for (const { s, summary } of edits) {
        r.clock.t = s + HOUR
        const id = db.prepare("INSERT INTO hours (start_wall_ms,end_wall_ms,tz,status,updated_wall_ms) VALUES (?,?,'UTC','facts',?)").run(s, s + HOUR, r.clock.t).lastInsertRowid
        r.storage.correct(Number(id), 'summary', summary)
      }
      r.clock.t = intervals.at(-1)!.e + HOUR
      const queue = new SyncQueue(':memory:')
      try {
        const sync = new ReaderSync(new Reader(db, () => r.clock.t), queue)
        let batch = await sync.batch({ type: 'sync', config }, () => {})
        const blocks = []
        while (batch.blocks.length) {
          blocks.push(...batch.blocks)
          batch = await sync.batch({ type: 'sync-ack', blocks: batch.blocks }, () => {})
        }
        const daily = Array.from({ length: days - holdout }, totals)
        for (const item of truth) {
          let covered = 0
          for (const b of blocks) {
            const ms = Math.min(b.endMs, item.e) - Math.max(b.startMs, item.s)
            if (ms <= 0) continue
            covered += ms
            for (const bucket of [run.overall, daily[item.day - holdout]!, ...[item.app, item.kind, item.fresh ? 'new' : 'existing or internal'].map(key => run.breakdown[key] ??= totals())]) {
              score(bucket, item, b.clientId, b.projectId, ms / MIN)
            }
          }
          assert.equal(covered, item.e - item.s)
        }
        run.daily.push(...daily)
      } finally { queue.close() }
    }
  } finally { r.close() }
}
assert.equal(requests, 0)
console.log(JSON.stringify({ seed, fixtureSha256: hash.digest('hex'), staff, days, holdoutDays: days - holdout,
  editsPerPerson: 6, attributionTokensPerEmployeeDay: 0, attributionNetworkCalls: requests, attributionTokens: 0, attributionCostUsd: 0,
  results: results.map(({ overall: t, ...rest }) => ({ ...rest, overall: t,
    precision: t.correct / t.assigned, coverage: t.assigned / t.minutes, clientMinutesCorrect: t.correct / t.clientMinutes,
    wrongMinutesPerEmployeeDay: t.wrong / rest.daily.length, projectPrecision: t.projectCorrect / t.projectAssigned,
    projectCoverage: t.projectAssigned / t.minutes })) }))
