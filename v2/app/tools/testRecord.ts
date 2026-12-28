// Fills one invented person's record in the TEST app from her server's own days, through the engine's normalizer and
// storage. Usage: testRecord.js <people.json>, where { orgId, memberId, shell, blocks: [{ start, end, kind, app, title, site }] }
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Normalizer, Privacy } from '../../capture/normalize.ts'
import type { AppIdentity, Kind, Line, LineOf, ObsByKind } from '../../capture/protocol.ts'
import { Store } from '../../capture/store.ts'
import { Storage } from '../../storage/index.ts'

interface Block { start: number; end: number; kind: string; app?: string; title?: string; site?: string }
const { orgId, memberId, shell, blocks } = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { orgId: string; memberId: string; shell: string; blocks: Block[] }
const dir = path.join(shell, 'members', createHash('sha256').update(JSON.stringify([orgId, memberId])).digest('hex'))
if (existsSync(path.join(dir, 'daylens-v2.sqlite'))) process.exit(0)
mkdirSync(dir, { recursive: true })

const IDS: Record<string, string> = {
  Excel: 'com.microsoft.Excel', Word: 'com.microsoft.Word', PowerPoint: 'com.microsoft.Powerpoint', Outlook: 'com.microsoft.Outlook',
  Teams: 'com.microsoft.teams2', Edge: 'com.microsoft.edgemac', Acrobat: 'com.adobe.Acrobat.Pro',
}
const LONG: Record<string, string> = { Excel: 'Microsoft Excel', Word: 'Microsoft Word', PowerPoint: 'Microsoft PowerPoint', Outlook: 'Microsoft Outlook', Teams: 'Microsoft Teams', Edge: 'Microsoft Edge', Acrobat: 'Adobe Acrobat' }
const identity = (name: string): AppIdentity => ({ app_id: IDS[name] ?? 'example.' + name.toLowerCase().replaceAll(' ', '-'), name: LONG[name] ?? name, path: `/Applications/${LONG[name] ?? name}.app`, pid: 100, registered_browser: false, engine: 'none', signer: null, version_info: null, identity_state: 'ok', store: null })

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
const offset = (ms: number) => -new Date(ms).getTimezoneOffset()
let seq = 0
let run = ''
const line = <K extends Kind>(kind: K, obs: ObsByKind[K], wallMs: number): Line =>
  ({ v: 1, run, seq: seq++, boot: 'boot-seed', t: { wall_ms: wallMs, mono_us: wallMs * 1000, tz, tz_offset_min: offset(wallMs) }, platform: 'macos', source: 'seed', kind, obs }) as Line

const store = new Store(dir)
const storage = new Storage(store, dir, { deletionStallMs: Infinity })
const normalizer = new Normalizer(store, new Privacy(store.exclusions()))
storage.attachCapture({ interrupt: () => normalizer.interrupt({ wall_ms: Date.now(), mono_us: null, boot: null }), setPrivacy: (p) => normalizer.setPrivacy(p) })
const granted = { accessibility: 'granted' } as const

const days = Map.groupBy(blocks.toSorted((a, b) => a.start - b.start), (b) => new Date(b.start).toLocaleDateString('en-CA'))
for (const [day, list] of days) {
  run = 'run-seed-' + day
  const from = list[0]!.start
  const to = list.at(-1)!.end
  store.startRun(line('hello', { awake_us: 0, helper: 'seed', boot_identity: 'kernel', version: '1', pid: 1, os: 'seed', permissions: granted, config: { heartbeat_s: 15, idle_threshold_s: 120, reconcile_s: 60 } }, from) as LineOf<'hello'>)
  normalizer.handle(line('power', { state: 'resume_user' }, from))
  for (const [i, b] of list.entries()) {
    if (b.kind !== 'work' || !b.app) {
      normalizer.handle(line('power', { state: 'sleep' }, b.start))
      if (i < list.length - 1) normalizer.handle(line('power', { state: 'resume_user' }, b.end - 1000))
      continue
    }
    if (i && list[i - 1]!.end < b.start - 60_000) {
      normalizer.handle(line('power', { state: 'sleep' }, list[i - 1]!.end))
      normalizer.handle(line('power', { state: 'resume_user' }, b.start - 1000))
    }
    const app = identity(b.app)
    const title = b.title ?? null
    const window = { window: `w${day}${i}`, title, title_state: title ? 'ok' : 'empty' } as const
    normalizer.handle(line('focus', { trigger: 'app_changed', app, window }, b.start))
    if (b.app === 'Edge' && b.site) {
      store.insertObservation({
        run: 'run-seed-ext', seq: seq++, boot: 'boot-seed', platform: 'macos', source: 'browser_ext', kind: 'page', event_wall_ms: b.start, event_mono_us: b.start * 1000,
        tz, tz_offset_min: offset(b.start), app_id: app.app_id, app_name: app.name, app_path: app.path, pid: 100,
        window: 'ext:1', title: title ?? b.site, title_raw: null, title_state: 'ok', state: 'normal', detail: null, url: `https://${b.site}/`,
      })
    }
    for (let t = b.start + 60_000; t < b.end; t += 60_000) normalizer.handle(line('focus', { trigger: 'reconcile', app, window }, t))
  }
  store.recordHeartbeat(line('heartbeat', { awake_us: 0, permissions: granted, registrations: { focus: true, session: true, power: true }, titles: 'ok', stall_ms: 0, dropped: 0 }, to))
  normalizer.handle(line('power', { state: 'sleep' }, to))
}
store.flush(true)
storage.start()
await storage.derivationSettled()
storage.stop()
store.close()
writeFileSync(path.join(dir, 'shell.json'), JSON.stringify({ onboarded: true, sawFirm: true, appearance: 'system' }))
process.stdout.write(`${days.size} days\n`)
