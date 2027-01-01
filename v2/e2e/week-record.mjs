import { Store } from '../capture/store.ts'
import { Normalizer, Privacy } from '../capture/normalize.ts'
import { Storage } from '../storage/index.ts'
import { app } from '../app/tools/worlds.ts'
import pkg from '../package.json' with { type: 'json' }

export async function record(dir, days, titles = ['Lakeside stock count — Amber envelope.xlsx', 'Piano booking', 'Lakeside revenue testing']) {
  const store = new Store(dir)
  const storage = new Storage(store, dir, { deletionStallMs: Infinity, now: () => Date.parse(days.at(-1) + 'T17:30:00+02:00') })
  const normalizer = new Normalizer(store, new Privacy(store.exclusions()))
  storage.attachCapture({ interrupt: () => normalizer.interrupt({ wall_ms: Date.now(), mono_us: null, boot: null }), setPrivacy: p => normalizer.setPrivacy(p) })
  const excel = app('excel', 'Excel', 'C:\\Example\\Excel.exe')
  const notes = app('notepad', 'Notepad', 'C:\\Example\\Notepad.exe')
  const word = app('word', 'Word', 'C:\\Example\\Word.exe')
  const permissions = { accessibility: 'granted' }
  for (const date of days) {
    let seq = 0
    const line = (kind, obs, wall_ms) => ({
      v: 1, run: `example-${date}`, seq: seq++, boot: 'example', platform: 'windows', source: 'seed',
      t: { wall_ms, mono_us: wall_ms * 1000, tz: 'Africa/Kigali', tz_offset_min: 120 }, kind, obs,
    })
    const at = minute => Date.parse(date + 'T08:00:00+02:00') + minute * 60_000
    store.startRun(line('hello', {
      awake_us: 0, helper: 'seed', boot_identity: 'kernel', version: '1', pid: 1, os: 'seed',
      permissions, config: { heartbeat_s: 15, idle_threshold_s: 120, reconcile_s: 60 },
    }, at(0)))
    normalizer.handle(line('power', { state: 'resume_user' }, at(0)))
    for (const [from, to, app, title] of [
      [0, 240, excel, titles[0]],
      [240, 300, notes, titles[1]],
      [300, 540, word, titles[2]],
    ]) {
      for (let m = from; m < to; m++) normalizer.handle(line('focus', {
        trigger: m === from ? 'app_changed' : 'reconcile', app, window: { window: `w${from}`, title, title_state: 'ok' },
      }, at(m)))
    }
    store.recordHeartbeat(line('heartbeat', { awake_us: 0, permissions, registrations: { focus: true, session: true, power: true }, titles: 'ok', stall_ms: 0, dropped: 0 }, at(540)))
    normalizer.handle(line('power', { state: 'sleep' }, at(540)))
  }
  store.flush(true)
  storage.start()
  await storage.derivationSettled()
  await storage.stop()
  store.close()
  return pkg.version
}
