import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { Reader } from '../app/reader/queries.ts'
import { APP_CAPTURE_FLAGS } from '../capture/appFlags.ts'
import { DB_FILE } from '../capture/store.ts'
import { appsByName, readV1Privacy } from '../capture/v1Privacy.ts'
import { openReadOnly } from '../retrieval/reader.ts'
import { Derived } from '../storage/derive.ts'
import { claude, claudeCtx } from './agents/fixtures.ts'
import { tempDir } from './support/tmp.ts'

const SERVICE = fileURLToPath(new URL('../capture/service.ts', import.meta.url))
const FAKE = fileURLToPath(new URL('./support/fakeHelper.ts', import.meta.url))

interface Gap {
  reason: string
  start_wall_ms: number
  end_wall_ms: number | null
  detail: string | null
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(cond: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting')
    await sleep(25)
  }
}

function startService(dataDir: string, work: string, env: Record<string, string> = {}, args: string[] = []): { proc: ChildProcess; log: () => string } {
  let log = ''
  const proc = spawn(process.execPath, [SERVICE, '--helper', process.execPath, '--helper-arg', FAKE, '--data-dir', dataDir, '--deletion-stall-ms', 'Infinity', '--heartbeat-s', '1', '--hang-after-s', '1.5', '--tick-ms', '100', ...args], {
    env: { ...process.env, FAKE_HB_MS: '100', FAKE_PIDFILE: path.join(work, 'pids'), FAKE_EOF_FILE: path.join(work, 'eof'), ...env },
    stdio: [WIN ? 'pipe' : 'ignore', 'ignore', 'pipe'],
  })
  proc.stderr!.setEncoding('utf8').on('data', (c: string) => (log += c))
  return { proc, log: () => log }
}

function helperPids(work: string): number[] {
  const f = path.join(work, 'pids')
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(Number) : []
}

function gaps(dataDir: string): Gap[] {
  const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
  try {
    return db.prepare('SELECT reason, start_wall_ms, end_wall_ms, detail FROM capture_gaps ORDER BY id').all() as Gap[]
  } finally {
    db.close()
  }
}

const WIN = process.platform === 'win32'

async function stopService(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return
  const exited = new Promise((r) => proc.once('exit', r))
  // Windows has no SIGTERM (kill ends the process at once); the service stops cleanly when its stdin closes.
  if (WIN && proc.stdin) proc.stdin.end()
  else proc.kill('SIGTERM')
  await exited
}

function setup() {
  const work = tempDir('dl-svc-')
  return { work, dataDir: path.join(work, 'data') }
}

test('only the Daylens that owns the browser extension opens its socket', { skip: WIN }, async () => {
  for (const [args, open] of [[[], true], [['--no-extension'], false]] as [string[], boolean][]) {
    const { work, dataDir } = setup()
    const socket = path.join(work, 'browser', 'browser.sock')
    const s = startService(dataDir, work, { DAYLENS_V2_BROWSER_SOCKET: socket }, args)
    try {
      await waitFor(() => helperPids(work).length > 0 && (!open || s.log().includes('browser socket listening')))
      assert.equal(existsSync(socket), open)
    } finally {
      await stopService(s.proc)
    }
    assert.equal(s.log().includes('browser socket'), open)
  }
})

test('the service accepts a subscription command without an API key field', async () => {
  const { dataDir } = setup()
  const proc = spawn(process.execPath, [SERVICE, '--helper', process.execPath, '--helper-arg', FAKE, '--data-dir', dataDir])
  let out = ''
  let log = ''
  proc.stdout.on('data', (chunk) => { out += chunk })
  proc.stderr.on('data', (chunk) => { log += chunk })
  try {
    proc.stdin.write(JSON.stringify({ op: 'ai', id: 'setup', claude: 'missing-daylens-test-binary' }) + '\n')
    await waitFor(() => out.includes('"id":"setup"') || log.includes('unknown_op'))
    assert.ok(out.includes('"id":"setup","ok":true'))
  } finally {
    await stopService(proc)
  }
})

test('the service tells the app its capture health on stdout', async () => {
  const { work, dataDir } = setup()
  const proc = spawn(process.execPath, [SERVICE, '--helper', process.execPath, '--helper-arg', FAKE, '--data-dir', dataDir, '--deletion-stall-ms', 'Infinity', '--heartbeat-s', '1', '--tick-ms', '100'], {
    env: { ...process.env, FAKE_HB_MS: '100', FAKE_PIDFILE: path.join(work, 'pids'), FAKE_EOF_FILE: path.join(work, 'eof') },
    stdio: [WIN ? 'pipe' : 'ignore', 'pipe', 'ignore'],
  })
  let out = ''
  proc.stdout!.setEncoding('utf8').on('data', (c: string) => (out += c))
  try {
    await waitFor(() => out.includes('"op":"capture_health"'))
    const line = JSON.parse(out.split('\n').find((l) => l.includes('capture_health'))!) as { store: Record<string, unknown> }
    assert.deepEqual(Object.keys(line.store).sort(), ['committedWallMs', 'contendedSinceWallMs', 'droppedOps', 'failingSinceWallMs', 'pendingOps', 'scrubPending'])
    assert.equal(line.store.droppedOps, 0)
    assert.equal(line.store.failingSinceWallMs, null)
  } finally {
    await stopService(proc)
  }
})

test('the service runs without being given a deletion stall time', async () => {
  const { work, dataDir } = setup()
  const proc = spawn(process.execPath, [SERVICE, '--helper', process.execPath, '--helper-arg', FAKE, '--data-dir', dataDir, '--heartbeat-s', '1', '--tick-ms', '100'], {
    env: { ...process.env, FAKE_HB_MS: '100', FAKE_PIDFILE: path.join(work, 'pids'), FAKE_EOF_FILE: path.join(work, 'eof') },
    stdio: [WIN ? 'pipe' : 'ignore', 'pipe', 'ignore'],
  })
  let out = ''
  proc.stdout!.setEncoding('utf8').on('data', (c: string) => (out += c))
  try {
    await waitFor(() => out.includes('"op":"capture_health"') || proc.exitCode !== null)
    assert.equal(proc.exitCode, null)
  } finally {
    await stopService(proc)
  }
})

// Sleep is simulated by suspending processes with SIGSTOP, which Windows does not have.
const noStop = process.platform === 'win32' ? 'no SIGSTOP on Windows' : false

test('a whole-machine pause (service and helper suspended together) is not a hang', { skip: noStop }, async () => {
  const { work, dataDir } = setup()
  const svc = startService(dataDir, work)
  await waitFor(() => svc.log().includes('helper hello'))
  await sleep(300)
  const [helper] = helperPids(work)
  process.kill(helper!, 'SIGUSR1')
  await sleep(100)
  process.kill(svc.proc.pid!, 'SIGSTOP')
  process.kill(helper!, 'SIGSTOP')
  await sleep(3500)
  process.kill(helper!, 'SIGUSR2')
  process.kill(helper!, 'SIGCONT')
  process.kill(svc.proc.pid!, 'SIGCONT')
  await sleep(2500)
  assert.deepEqual(helperPids(work), [helper], 'helper was not restarted')
  assert.ok(!svc.log().includes('helper hung'))
  await stopService(svc.proc)
  assert.deepEqual(gaps(dataDir).map((g) => g.reason), ['service_starting'], 'sleep reported by the helper leaves no capture gap')
})

test('the same pause with no sleep reported is recorded as an unexplained helper stall', { skip: noStop }, async () => {
  const { work, dataDir } = setup()
  const svc = startService(dataDir, work)
  await waitFor(() => svc.log().includes('helper hello'))
  await sleep(300)
  const [helper] = helperPids(work)
  process.kill(svc.proc.pid!, 'SIGSTOP')
  process.kill(helper!, 'SIGSTOP')
  await sleep(3500)
  process.kill(helper!, 'SIGCONT')
  process.kill(svc.proc.pid!, 'SIGCONT')
  await sleep(1500)
  assert.deepEqual(helperPids(work), [helper], 'no false hang')
  await stopService(svc.proc)
  const stalled = gaps(dataDir).filter((g) => g.reason === 'helper_stalled')
  assert.equal(stalled.length, 1)
  assert.ok(stalled[0]!.end_wall_ms! - stalled[0]!.start_wall_ms >= 3000)
})

test('killing the service stops the helper and the next start records an unclean service_down gap', async () => {
  const { work, dataDir } = setup()
  const svc = startService(dataDir, work)
  await waitFor(() => svc.log().includes('helper hello'))
  await sleep(1500)
  const killedAt = Date.now()
  svc.proc.kill('SIGKILL')
  const [helper] = helperPids(work)
  const alive = () => {
    try {
      process.kill(helper!, 0)
      return true
    } catch {
      return false
    }
  }
  // On Windows the helper can die writing to the broken pipe before it reads the end of its input. An orphaned helper
  // never stops, so how soon it stops is the runner's speed, not the behaviour.
  await waitFor(() => existsSync(path.join(work, 'eof')) || !alive())
  await sleep(1000)
  const svc2 = startService(dataDir, work)
  await waitFor(() => svc2.log().includes('helper hello'))
  await stopService(svc2.proc)
  const down = gaps(dataDir).find((g) => g.reason === 'service_down')!
  assert.equal(JSON.parse(down.detail!).clean_stop, false)
  assert.ok(down.start_wall_ms <= killedAt && killedAt - down.start_wall_ms < 2000, 'starts at the last committed heartbeat')
  assert.ok(down.end_wall_ms! > killedAt + 900)
})

test('a clean stop and restart records a clean service_down gap with no overlap', async () => {
  const { work, dataDir } = setup()
  const svc = startService(dataDir, work)
  await waitFor(() => svc.log().includes('helper hello'))
  await sleep(500)
  await stopService(svc.proc)
  assert.ok(svc.log().includes('helper bye reason=shutdown'))
  const svc2 = startService(dataDir, work)
  await waitFor(() => svc2.log().includes('helper hello'))
  await stopService(svc2.proc)
  const g = gaps(dataDir)
  assert.deepEqual(g.map((x) => x.reason), ['service_starting', 'service_down'])
  assert.equal(JSON.parse(g[1]!.detail!).clean_stop, true)
  assert.ok(g[1]!.start_wall_ms >= g[0]!.end_wall_ms!, 'gaps do not overlap')
  assert.ok(g.every((x) => x.end_wall_ms !== null))
})

// Why the real-helper tests require the bye: a clean exit alone does not show the helper stopped by itself.
test('a helper that ignores shutdown is killed after the grace: the service still exits 0, with no bye logged', async () => {
  const { work, dataDir } = setup()
  const svc = startService(dataDir, work, { FAKE_MODE: 'ignore_shutdown' })
  try {
    await waitFor(() => svc.log().includes('helper hello'))
    await stopService(svc.proc)
    assert.equal(svc.proc.exitCode, 0)
    assert.doesNotMatch(svc.log(), /helper bye/)
  } finally {
    await stopService(svc.proc)
  }
})

test('the stop op stops the service as cleanly as a signal: how the app stops capture in its utility process', async () => {
  const { work, dataDir } = setup()
  let log = ''
  const proc = spawn(process.execPath, [SERVICE, '--helper', process.execPath, '--helper-arg', FAKE, '--data-dir', dataDir, '--deletion-stall-ms', 'Infinity', '--heartbeat-s', '1', '--tick-ms', '100'], {
    env: { ...process.env, FAKE_HB_MS: '100', FAKE_PIDFILE: path.join(work, 'pids'), FAKE_EOF_FILE: path.join(work, 'eof') },
    stdio: ['pipe', 'ignore', 'pipe'],
  })
  proc.stderr!.setEncoding('utf8').on('data', (c: string) => (log += c))
  try {
    await waitFor(() => log.includes('helper hello'))
    const exited = new Promise<number | null>((r) => proc.once('exit', r))
    proc.stdin!.write(JSON.stringify({ op: 'stop' }) + '\n')
    assert.equal(await Promise.race([exited, sleep(5000).then(() => 'still running')]), 0)
  } finally {
    await stopService(proc)
  }
  assert.ok(log.includes('helper bye reason=shutdown'))
  const svc2 = startService(dataDir, work)
  await waitFor(() => svc2.log().includes('helper hello'))
  await stopService(svc2.proc)
  assert.equal(JSON.parse(gaps(dataDir).find((g) => g.reason === 'service_down')!.detail!).clean_stop, true)
})

test('a staging copy left by a first read cut short is removed at startup, with agent access off', async () => {
  const { work, dataDir } = setup()
  mkdirSync(dataDir, { recursive: true })
  const leftovers = ['agent-backfill.sqlite', 'agent-backfill.sqlite-wal', 'agent-backfill.sqlite-shm'].map((f) => path.join(dataDir, f))
  for (const f of leftovers) writeFileSync(f, 'synthetic staging')
  const svc = startService(dataDir, work)
  await waitFor(() => svc.log().includes('helper hello'))
  await stopService(svc.proc)
  assert.deepEqual(leftovers.filter((f) => existsSync(f)), [])
})

test('downtime after a crash is measured even when the clock was set back an hour meanwhile', async () => {
  const { work, dataDir } = setup()
  const svc = startService(dataDir, work)
  await waitFor(() => svc.log().includes('helper hello'))
  await sleep(1600)
  svc.proc.kill('SIGKILL')
  await sleep(2000)
  const svc2 = startService(dataDir, work, { FAKE_WALL_OFFSET_MS: String(-3_600_000) })
  await waitFor(() => svc2.log().includes('helper hello'))
  await sleep(300)
  await stopService(svc2.proc)
  const down = gaps(dataDir).find((g) => g.reason === 'service_down')!
  const span = down.end_wall_ms! - down.start_wall_ms
  assert.ok(span >= 1900 && span < 6000, `the ~2 s outage is recorded, not collapsed by the rollback (${span} ms)`)
  assert.equal(JSON.parse(down.detail!).measured, 'monotonic')
})

async function rollbackOutage(boot: 'counter' | 'clock' | 'clockfixed', extra: Record<string, string> = {}): Promise<{ down: Gap; runs: { boot_identity: string }[] }> {
  const { work, dataDir } = setup()
  const svc = startService(dataDir, work, { FAKE_BOOT: boot })
  await waitFor(() => svc.log().includes('helper hello'))
  await sleep(1600)
  svc.proc.kill('SIGKILL')
  await sleep(2000)
  const svc2 = startService(dataDir, work, { FAKE_BOOT: boot, FAKE_WALL_OFFSET_MS: String(-3_600_000), ...extra })
  await waitFor(() => svc2.log().includes('helper hello'))
  await sleep(300)
  await stopService(svc2.proc)
  const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
  const runs = db.prepare('SELECT boot_identity FROM capture_runs ORDER BY id').all() as { boot_identity: string }[]
  db.close()
  return { down: gaps(dataDir).find((g) => g.reason === 'service_down')!, runs }
}

test('Windows boot identity: with the kernel boot counter, a clock set back an hour still shows the outage', async () => {
  const { down, runs } = await rollbackOutage('counter')
  const span = down.end_wall_ms! - down.start_wall_ms
  assert.ok(span >= 1900 && span < 6000, `outage ${span} ms`)
  assert.equal(JSON.parse(down.detail!).measured, 'monotonic')
  assert.ok(runs.every((r) => r.boot_identity === 'kernel'))
})

test('Windows boot identity fallback: health says degraded and the outage is recorded as uncertain, never zero', async () => {
  const { down, runs } = await rollbackOutage('clock')
  assert.ok(down.end_wall_ms! - down.start_wall_ms >= 1)
  const d = JSON.parse(down.detail!)
  assert.equal(d.measured, 'uncertain_boot')
  assert.equal(d.uncertain, true)
  assert.ok(runs.every((r) => r.boot_identity === 'clock'), 'each run records that its boot identity was degraded')
})

test('a reboot during an outage with the clock set back records at least the new boot uptime, never zero', async () => {
  const { down } = await rollbackOutage('counter', { FAKE_NEW_BOOT_UPTIME_MS: '90000' })
  const span = down.end_wall_ms! - down.start_wall_ms
  assert.ok(span >= 89_000 && span < 100_000, `outage ${span} ms`)
  const d = JSON.parse(down.detail!)
  assert.equal(d.measured, 'lower_bound_new_boot')
  assert.equal(d.wall_clock_moved_back, true)
})

test('matching clock-derived boot names through the supervisor: the SQLite row is uncertain and never zero-length', async () => {
  const { work, dataDir } = setup()
  const svc = startService(dataDir, work, { FAKE_BOOT: 'clockfixed' })
  await waitFor(() => svc.log().includes('helper hello'))
  await sleep(1600)
  svc.proc.kill('SIGKILL')
  await sleep(500)
  // Same clock-derived name and a larger uptime: from the helper's side this cannot be told from a reboot.
  const svc2 = startService(dataDir, work, { FAKE_BOOT: 'clockfixed' })
  await waitFor(() => svc2.log().includes('helper hello'))
  await sleep(300)
  await stopService(svc2.proc)
  const down = gaps(dataDir).find((g) => g.reason === 'service_down')!
  assert.ok(down.end_wall_ms! - down.start_wall_ms >= 1, 'never a zero-length row')
  const d = JSON.parse(down.detail!)
  assert.equal(d.uncertain, true)
  assert.notEqual(d.measured, 'monotonic')
})

function v1Config(appData: string, folder: string, config: Record<string, unknown>): void {
  mkdirSync(path.join(appData, folder), { recursive: true })
  writeFileSync(path.join(appData, folder, 'config.json'), JSON.stringify(config))
}

// V1's data folders: the Mac app's, then its older name; on Windows and Linux, the app's and the Windows build's.
const [V1_FOLDER, V1_OTHER_FOLDER] = process.platform === 'darwin' ? ['Daylens Desktop', 'Daylens'] : ['Daylens', 'DaylensWindows']

for (const stop of ['quit', 'crash', 'sleep']) {
  test(`importing a later session keeps the beta interval after ${stop}`, async () => {
    const { work, dataDir } = setup()
    const env = { FAKE_BOOT: 'counter', FAKE_FOCUS_MS: '600000' }
    const first = startService(dataDir, work, {
      ...env, FAKE_MODE: stop === 'sleep' ? 'sleep_then_hang' : 'normal', FAKE_WALL_OFFSET_MS: '-86400000', DAYLENS_TEST_OFFSET_MS: '-86400000',
    })
    const read = (sql: string) => {
      const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
      try {
        return db.prepare(sql).pluck().get()
      } finally {
        db.close()
      }
    }
    const end = () => read('SELECT end_wall_ms FROM intervals ORDER BY start_wall_ms LIMIT 1')
    try {
      await waitFor(() => first.log().includes('helper hello'))
      await waitFor(() => stop === 'sleep' ? !!read("SELECT 1 FROM observations WHERE kind='power' AND state='sleep'") : !!read('SELECT 1 FROM intervals WHERE end_wall_ms > start_wall_ms'))
      if (stop === 'crash') {
        const exited = once(first.proc, 'exit')
        first.proc.kill('SIGKILL')
        await exited
      }
    } finally {
      if (first.proc.signalCode === null) await stopService(first.proc)
    }
    const before = end()
    assert.ok(before)
    assert.equal(read('SELECT end_reason FROM capture_runs'), stop === 'crash' ? null : 'service_stopped')
    v1Config(work, V1_FOLDER, {})
    const old = new Database(path.join(work, V1_FOLDER, 'daylens.sqlite'))
    old.exec(`CREATE TABLE app_sessions (id INTEGER PRIMARY KEY, bundle_id TEXT, app_name TEXT, start_time INTEGER, end_time INTEGER, duration_sec INTEGER);
      INSERT INTO app_sessions VALUES (1,'example.walk','Walk',${Date.now() - 3600000},NULL,600)`)
    old.close()
    const second = startService(dataDir, work, { ...env, FAKE_NEW_BOOT_UPTIME_MS: '200000' }, ['--v1-app-data', work])
    try {
      await waitFor(() => second.log().includes('helper hello'))
    } finally {
      await stopService(second.proc)
    }
    assert.equal(read("SELECT end_wall_ms-start_wall_ms FROM intervals WHERE app_name='Walk'"), 600000)
    assert.equal(JSON.parse(gaps(dataDir).find(g => g.reason === 'service_down')!.detail!).clean_stop, stop !== 'crash')
    assert.equal(end(), before)
    const db = new Database(path.join(dataDir, DB_FILE))
    try {
      new Derived(db).rebuild()
    } finally {
      db.close()
    }
    assert.equal(end(), before)
  })
}

test('resuming after review requests capture restart and restores opted-in agent sessions', async () => {
  const { work, dataDir } = setup()
  const appData = path.join(work, 'appData')
  v1Config(appData, V1_FOLDER, { trackingControlsEnabled: true, trackingExcludedSites: [null, 'hidden.invalid'] })
  const env = { HOME: work, USERPROFILE: work, CLAUDE_CONFIG_DIR: path.join(work, '.claude'), CODEX_HOME: path.join(work, '.codex') }
  const args = ['--v1-app-data', appData, '--agent-sessions']
  const review = spawn(process.execPath, [SERVICE, '--helper', process.execPath, '--helper-arg', FAKE, '--data-dir', dataDir, ...args, '--review-v1-privacy'], {
    env: { ...process.env, ...env, FAKE_PIDFILE: path.join(work, 'pids') },
  })
  let output = ''
  review.stdout.on('data', chunk => { output += chunk })
  const enabled = () => {
    const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
    try {
      return db.prepare("SELECT value FROM meta WHERE key='agent_sessions_enabled'").pluck().get()
    } finally {
      db.close()
    }
  }
  try {
    await waitFor(() => helperPids(work).length > 0)
    assert.equal(enabled(), '0')
    review.stdin.write('{"op":"resume","id":"review"}\n')
    await waitFor(() => output.includes('"op":"privacy_reviewed"'))
    assert.match(output, /"id":"review","ok":true/)
  } finally {
    await stopService(review)
  }
  const next = startService(dataDir, work, env, args)
  try {
    await waitFor(() => next.log().includes('helper hello'))
    assert.equal(enabled(), '1')
  } finally {
    await stopService(next.proc)
  }
})

test('installed over V1, a new store starts paused with the exclusions V1 kept, and only a new store reads them', async () => {
  const { work, dataDir } = setup()
  const appData = path.join(work, 'appData')
  v1Config(appData, V1_FOLDER, {
    trackingPaused: true,
    trackingControlsEnabled: true,
    trackingExcludedApps: ['com.example.Notes'],
    trackingExcludedSites: ['https://www.example.org/inbox'],
  })
  // A folder whose tracking controls were off: V1 recorded its listed apps, so they don't carry.
  v1Config(appData, V1_OTHER_FOLDER, { trackingControlsEnabled: false, trackingExcludedApps: ['com.example.recorded'] })
  const rows = () => {
    const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
    try {
      return {
        carried: db.prepare('SELECT match, value FROM exclusions WHERE is_default = 0 ORDER BY match, value').all(),
        pauses: db.prepare('SELECT until_wall_ms, app_id FROM pauses WHERE ended_wall_ms IS NULL').all(),
        owed: db.prepare(`SELECT value FROM meta WHERE key = 'pause_owed'`).get(),
      }
    } finally {
      db.close()
    }
  }
  const svc = startService(dataDir, work, {}, ['--v1-app-data', appData])
  await waitFor(() => svc.log().includes('helper hello'))
  await stopService(svc.proc)
  assert.deepEqual(rows(), {
    carried: [{ match: 'app_id', value: 'com.example.Notes' }, { match: 'site', value: 'example.org' }],
    pauses: [{ until_wall_ms: null, app_id: null }],
    owed: undefined,
  })
  assert.ok(gaps(dataDir).some((g) => g.reason === 'paused' && g.end_wall_ms === null))

  v1Config(appData, V1_FOLDER, { trackingPaused: true, trackingControlsEnabled: true, trackingExcludedApps: ['com.example.later'] })
  const svc2 = startService(dataDir, work, {}, ['--v1-app-data', appData])
  await waitFor(() => svc2.log().includes('helper hello'))
  await stopService(svc2.proc)
  assert.deepEqual(rows().carried, [{ match: 'app_id', value: 'com.example.Notes' }, { match: 'site', value: 'example.org' }])
})

test('an app V1 excluded by name carries as the bundle id of the installed app with that name', { skip: process.platform !== 'darwin' }, () => {
  const work = tempDir('daylens-v2-v1apps-')
  const apps = path.join(work, 'Applications')
  mkdirSync(path.join(apps, 'Example Notes.app', 'Contents'), { recursive: true })
  writeFileSync(
    path.join(apps, 'Example Notes.app', 'Contents', 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.example.notes</string></dict></plist>\n',
  )
  v1Config(path.join(work, 'appData'), 'Daylens Desktop', { trackingControlsEnabled: true, trackingExcludedApps: ['example notes', 'Not Installed'] })
  assert.deepEqual(readV1Privacy(path.join(work, 'appData'), 'darwin', appsByName([apps])), {
    paused: false,
    rules: [{ match: 'app_id', value: 'com.example.notes', label: 'example notes' }],
    unresolved: 1,
  })
})

// The name V1 saw is the one the app shows, which can differ from its file; Voice Memos is VoiceMemos.app.
test('an app V1 excluded by the name it shows carries even when its file is named differently', { skip: process.platform !== 'darwin' || !existsSync('/System/Applications/VoiceMemos.app') }, () => {
  assert.deepEqual(appsByName(['/System/Applications'])('Voice Memos'), ['com.apple.VoiceMemos'])
})

test('installed over a paused V1, browser history earlier that day is not read in: V1 recorded nothing then either', { skip: process.platform !== 'darwin' }, async () => {
  const { work, dataDir } = setup()
  const appData = path.join(work, 'appData')
  v1Config(appData, 'Daylens Desktop', { trackingPaused: true })
  const home = path.join(work, 'home')
  const chrome = path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  mkdirSync(path.join(chrome, 'Default'), { recursive: true })
  writeFileSync(path.join(chrome, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Invented' } } } }))
  const start = Date.now()
  const d = new Date(start)
  const visitAt = Math.max(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(), start - 60_000)
  const hist = new Database(path.join(chrome, 'Default', 'History'))
  hist.exec(`
    CREATE TABLE urls (id INTEGER PRIMARY KEY AUTOINCREMENT, url LONGVARCHAR, title LONGVARCHAR, hidden INTEGER DEFAULT 0 NOT NULL);
    CREATE TABLE visits (id INTEGER PRIMARY KEY AUTOINCREMENT, url INTEGER NOT NULL, visit_time INTEGER NOT NULL, transition INTEGER DEFAULT 0 NOT NULL,
      originator_cache_guid TEXT DEFAULT '');
    CREATE TABLE visit_source (id INTEGER PRIMARY KEY, source INTEGER NOT NULL);
    INSERT INTO urls (url, title) VALUES ('https://garden.example/plan', 'Garden plan');
  `)
  hist.prepare('INSERT INTO visits (url, visit_time, transition) VALUES (1, ?, ?)').run(BigInt(visitAt) * 1000n + 11_644_473_600_000_000n, 0x30000000)
  hist.close()
  const read = () => {
    if (!existsSync(path.join(dataDir, DB_FILE))) return null
    const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
    try {
      // The file exists a moment before its tables do.
      if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'meta'`).get()) return null
      return {
        status: db.prepare(`SELECT value FROM meta WHERE key = 'history_browsers'`).get() as { value: string } | undefined,
        from: Number((db.prepare(`SELECT value FROM meta WHERE key = 'history_from_wall_ms'`).get() as { value: string } | undefined)?.value),
        visits: (db.prepare(`SELECT count(*) AS n FROM observations WHERE kind = 'visit'`).get() as { n: number }).n,
      }
    } finally {
      db.close()
    }
  }
  const svc = startService(dataDir, work, { DAYLENS_V2_HISTORY_HOME: home }, ['--v1-app-data', appData, '--browser-history'])
  try {
    await waitFor(() => read()?.status !== undefined)
  } finally {
    await stopService(svc.proc)
  }
  const r = read()!
  assert.ok(r.from >= start, 'history is read from the carried pause, not the start of the day')
  assert.equal(r.visits, 0)
})

for (const failure of ['still writing', 'damaged']) {
  test(`browser history keeps new pages but not earlier ones when Daylens 1 is ${failure}`, { skip: !WIN && process.platform !== 'darwin' }, async () => {
    const { work, dataDir } = setup()
    const profile = path.join(work, V1_FOLDER)
    mkdirSync(profile)
    const file = path.join(profile, 'daylens.sqlite')
    const env: Record<string, string> = { HOME: work, USERPROFILE: work, DAYLENS_V2_HISTORY_HOME: work }
    if (failure === 'still writing') {
      const db = new Database(file)
      db.exec('CREATE TABLE app_sessions (id INTEGER PRIMARY KEY, start_time INTEGER)')
      db.close()
      const preload = `
        import fs from 'node:fs'
        import { createRequire, syncBuiltinESMExports } from 'node:module'
        if (process.argv[1] === ${JSON.stringify(SERVICE)}) {
          const Database = createRequire(process.argv[1])('better-sqlite3')
          const file = ${JSON.stringify(file)}
          const writer = new Database(file)
          const copy = fs.copyFileSync
          fs.copyFileSync = (src, ...args) => {
            copy(src, ...args)
            if (src === file) writer.exec('INSERT INTO app_sessions VALUES (1,123)')
          }
          syncBuiltinESMExports()
        }
      `
      env.NODE_OPTIONS = `--import=data:text/javascript;base64,${Buffer.from(preload).toString('base64')}`
    } else writeFileSync(file, 'damaged')
    const chrome = path.join(work, WIN ? 'AppData/Local/Google/Chrome/User Data' : 'Library/Application Support/Google/Chrome')
    mkdirSync(path.join(chrome, 'Default'), { recursive: true })
    writeFileSync(path.join(chrome, 'Local State'), JSON.stringify({ profile: { info_cache: { Default: {} } } }))
    if (WIN) {
      env.LOCALAPPDATA = path.join(work, 'AppData/Local')
      mkdirSync(path.join(chrome, '../Application'))
      writeFileSync(path.join(chrome, '../Application/chrome.exe'), '')
    }
    const hist = new Database(path.join(chrome, 'Default', 'History'))
    hist.exec(`CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, hidden INTEGER);
      CREATE TABLE visits (id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER, transition INTEGER, originator_cache_guid TEXT);
      CREATE TABLE visit_source (id INTEGER PRIMARY KEY, source INTEGER);
      INSERT INTO urls VALUES (1,'https://earlier.example/','Earlier',0),(2,'https://new.example/','New',0)`)
    const add = hist.prepare("INSERT INTO visits VALUES (NULL,?,?,805306368,'')")
    const timestamp = (ms: number) => BigInt(ms) * 1000n + 11_644_473_600_000_000n
    const start = Date.now()
    add.run(1, timestamp(start - 60_000))
    const svc = startService(dataDir, work, env, ['--v1-app-data', work, '--browser-history', '--reconcile-s', '1'])
    try {
      await waitFor(() => svc.log().includes('helper hello'))
      assert.match(svc.log(), /v1 history import failed/)
      const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
      try {
        const meta = db.prepare('SELECT value FROM meta WHERE key=?').pluck()
        assert.ok(Number(meta.get('history_from_wall_ms')) >= start)
        await waitFor(() => !!meta.get('history_browsers'))
        add.run(2, timestamp(Date.now()))
        const visits = db.prepare("SELECT url FROM observations WHERE kind='visit'").pluck()
        await waitFor(() => visits.all().length > 0)
        assert.deepEqual(visits.all(), ['https://new.example/'])
      } finally {
        db.close()
      }
    } finally {
      hist.close()
      await stopService(svc.proc)
    }
  })
}

test('started the way the app starts it, the service records agent sessions from the home folder', async () => {
  const { work, dataDir } = setup()
  const home = path.join(work, 'home')
  const c = claudeCtx()
  const project = path.join(home, '.claude', 'projects', '-w')
  mkdirSync(project, { recursive: true })
  const at = Date.now() - 60_000
  writeFileSync(path.join(project, `${c.session}.jsonl`), [claude.prompt(c, at, 'hi'), claude.assistant(c, at + 1000, 'end_turn')].map((l) => l + '\n').join(''))
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') }
  const svc = startService(dataDir, work, env, [...APP_CAPTURE_FLAGS])
  const turns = () => {
    const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
    try {
      return (db.prepare('SELECT count(*) AS n FROM agent_turns WHERE session_id = ?').get(c.session) as { n: number }).n
    } catch {
      return 0
    } finally {
      db.close()
    }
  }
  try {
    await waitFor(() => existsSync(path.join(dataDir, DB_FILE)) && turns() > 0, 30_000)
    assert.equal(turns(), 1)
  } finally {
    await stopService(svc.proc)
  }
  const enabled = () => {
    const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
    try {
      return db.prepare("SELECT value FROM meta WHERE key = 'agent_sessions_enabled'").pluck().get()
    } finally {
      db.close()
    }
  }
  assert.equal(enabled(), '1')
  const off = startService(dataDir, work, env)
  try {
    await waitFor(() => enabled() === '0')
    assert.equal(turns(), 1)
  } finally {
    await stopService(off.proc)
  }
})

test('a work record takes no agent session from before Start Daylens', async () => {
  const { work, dataDir } = setup()
  const home = path.join(work, 'home')
  const project = path.join(home, '.claude', 'projects', '-w')
  mkdirSync(project, { recursive: true })
  const start = Date.now() - 60_000
  const [before, after] = [claudeCtx(), claudeCtx()]
  for (const [c, at] of [[before, start - 3_600_000], [after, start + 1000]] as const)
    writeFileSync(path.join(project, `${c.session}.jsonl`), [claude.prompt(c, at, 'hi'), claude.assistant(c, at + 1000, 'end_turn')].map((l) => l + '\n').join(''))
  const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex') }
  const svc = startService(dataDir, work, env, ['--agent-sessions', '--record-from', String(start)])
  const sessions = () => {
    if (!existsSync(path.join(dataDir, DB_FILE))) return []
    const db = new Database(path.join(dataDir, DB_FILE), { readonly: true })
    try {
      return db.prepare('SELECT DISTINCT session_id FROM agent_turns').pluck().all()
    } catch {
      return []
    } finally {
      db.close()
    }
  }
  try {
    await waitFor(() => sessions().length > 0, 30_000)
    await sleep(6000)
    assert.deepEqual(sessions(), [after.session])
  } finally {
    await stopService(svc.proc)
  }
})

test('two recorders on one computer: the second refuses to start, records nothing, and starts once the first has stopped', async () => {
  const [personal, enterprise] = [setup(), setup()]
  const shared = path.join(personal.work, 'shared')
  const as = (edition: string) => ['--turn-dir', shared, '--edition', edition]
  const started = (s: { log: () => string }) => waitFor(() => s.log().includes('[capture] started'), 20_000)
  const first = startService(personal.dataDir, personal.work, {}, as('personal'))
  try {
    await started(first)
    const second = startService(enterprise.dataDir, enterprise.work, {}, as('enterprise'))
    const [code] = await once(second.proc, 'exit') as [number]
    assert.notEqual(code, 0)
    assert.match(second.log(), /another capture service/)
    assert.deepEqual(helperPids(enterprise.work), [], 'its helper never ran')
  } finally {
    await stopService(first.proc)
  }
  const third = startService(enterprise.dataDir, enterprise.work, {}, as('enterprise'))
  try {
    await started(third)
    const db = new Database(path.join(enterprise.dataDir, DB_FILE), { readonly: true })
    try {
      const { since, until } = db.prepare('SELECT since_wall_ms AS since, until_wall_ms AS until FROM pauses').get() as { since: number; until: number }
      assert.equal(since, 0)
      assert.ok(Date.now() - until < 60_000, 'nothing from before it took over joins its record')
    } finally {
      db.close()
    }
  } finally {
    await stopService(third.proc)
  }
})

test('with no helper, --init-only creates and migrates an empty store the reader opens, then exits without capturing', async () => {
  const { dataDir } = setup()
  let log = ''
  const proc = spawn(process.execPath, [SERVICE, '--init-only', '--data-dir', dataDir], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 20_000 })
  proc.stderr!.setEncoding('utf8').on('data', (c: string) => (log += c))
  const [code, signal] = (await once(proc, 'exit')) as [number | null, string | null]
  assert.deepEqual([code, signal], [0, null], log)
  assert.doesNotMatch(log, /started|helper/)
  const db = openReadOnly(path.join(dataDir, DB_FILE))
  try {
    db.pragma('query_only = ON')
    const reader = new Reader(db)
    const day = reader.read(() => reader.day(new Date().toLocaleDateString('en-CA')))
    assert.ok(Array.isArray(day.hours))
    assert.equal(reader.read(() => reader.recording()).pause, null)
  } finally {
    db.close()
  }
})
