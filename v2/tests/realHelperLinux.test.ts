// The real Linux helper, started the way the app starts it, under a real X server and window manager (Xvfb and
// openbox) and a stand-in logind (python-dbusmock) on a private bus. Linux CI publishes the helper and installs these
// first, so there a missing piece fails; a run from source without them skips, and other platforms always skip.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { helperPath } from '../app/main/helperPath.ts'
import { DB_FILE } from '../capture/store.ts'
import { parseLine, type Line } from '../capture/protocol.ts'
import { tempDir } from './support/tmp.ts'

const V2 = fileURLToPath(new URL('..', import.meta.url))
const HELPER = helperPath('linux', false, V2, '') ?? ''
const SERVICE = fileURLToPath(new URL('../capture/service.ts', import.meta.url))
const TOOLS = ['Xvfb', 'openbox', 'xdotool', 'xterm', 'xprop', 'dbus-daemon', 'unshare']
const missing = process.platform !== 'linux' ? [] : [
  ...TOOLS.filter((t) => spawnSync('sh', ['-c', `command -v ${t}`]).status !== 0),
  ...(spawnSync('python3', ['-c', 'import dbusmock']).status === 0 ? [] : ['python3-dbusmock']),
  ...(spawnSync('unshare', ['--user', '--map-current-user', '--pid', '--fork', 'true']).status === 0 ? [] : ['unprivileged namespaces']),
]
const skip =
  process.platform !== 'linux' ? 'the Linux helper runs only on Linux'
  : !process.env.CI && !existsSync(HELPER) ? 'the Linux helper is not published (README)'
  : !process.env.CI && missing.length > 0 ? `missing ${missing.join(', ')}`
  : false
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function until(cond: () => boolean, ms: number, what: () => string): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) assert.fail(what())
    await sleep(100)
  }
}

/** A process whose output is kept, ended with its group when the test is done. */
function run(cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  const proc = spawn(cmd, args, { env, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
  let out = ''
  let err = ''
  proc.stdout!.setEncoding('utf8').on('data', (c: string) => (out += c))
  proc.stderr!.setEncoding('utf8').on('data', (c: string) => (err += c))
  const closed = new Promise<{ code: number | null; signal: string | null }>((r) => proc.once('close', (code, signal) => r({ code, signal })))
  return { proc, out: () => out, err: () => err, closed }
}

const stop = (p: ChildProcess) => {
  try {
    if (p.exitCode === null && p.signalCode === null) process.kill(-p.pid!, 'SIGKILL')
  } catch {}
}

/** An X server with a window manager, and a system bus whose logind is a stand-in holding one session, c1. */
async function world() {
  const procs: ChildProcess[] = []
  try {
    return await start(procs)
  } catch (e) {
    procs.forEach(stop)
    throw e
  }
}

async function start(procs: ChildProcess[]) {
  const xvfb = run('Xvfb', ['-displayfd', '1', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'])
  procs.push(xvfb.proc)
  await until(() => /^\d+\n/.test(xvfb.out()), 10_000, () => `Xvfb did not start: ${xvfb.err()}`)
  const display = `:${xvfb.out().trim()}`
  const bus = run('dbus-daemon', ['--session', '--nofork', '--print-address=1'])
  procs.push(bus.proc)
  await until(() => bus.out().includes('\n'), 10_000, () => `dbus-daemon did not start: ${bus.err()}`)
  const address = bus.out().trim()
  const env = { ...process.env, WAYLAND_DISPLAY: '', DISPLAY: display, DBUS_SYSTEM_BUS_ADDRESS: address, DBUS_SESSION_BUS_ADDRESS: address, XDG_SESSION_ID: 'c1', XDG_SESSION_TYPE: 'x11' }
  procs.push(run('openbox', [], env).proc)
  const logind = run('python3', ['-m', 'dbusmock', '--system', '--template', 'logind'], env)
  procs.push(logind.proc)
  await until(() => spawnSync('xprop', ['-root', '_NET_SUPPORTING_WM_CHECK'], { env, encoding: 'utf8' }).stdout.includes('window id'), 10_000, () => 'openbox did not start')
  const mock = (code: string) => {
    const r = spawnSync('python3', ['-c', `import dbus\nb = dbus.bus.BusConnection("${address}")\nobj = lambda p: b.get_object("org.freedesktop.login1", p)\n${code}`], { env, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`logind stand-in: ${r.stderr}`)
  }
  await until(() => {
    try {
      mock('obj("/org/freedesktop/login1")')
      return true
    } catch {
      return false
    }
  }, 10_000, () => `the logind stand-in did not start: ${logind.err()}`)
  mock(`obj("/org/freedesktop/login1").AddSession("c1", "seat0", dbus.UInt32(${process.getuid!()}), "tester", True, dbus_interface="org.freedesktop.DBus.Mock")`)
  const window = (title: string) => procs.push(run('xterm', ['-T', title, '-e', 'sleep', '600'], env).proc)
  // As a Flatpak app runs: in its own process namespace, where the process ID it puts on its window means nothing outside.
  const sandboxed = (title: string) => {
    const p = run('unshare', ['--user', '--map-current-user', '--pid', '--fork', 'xterm', '-T', title, '-e', 'sleep', '600'], env)
    procs.push(p.proc)
    return p
  }
  const xdotool = (...args: string[]) => {
    const r = spawnSync('xdotool', args, { env, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`xdotool ${args.join(' ')}: ${r.stderr}`)
  }
  return {
    env,
    window,
    sandboxed,
    xdotool,
    lock: (locked: boolean) => mock(`obj("/org/freedesktop/login1/session/c1").SetLockedHint(${locked ? 'True' : 'False'}, dbus_interface="org.freedesktop.login1.Session")`),
    sleep: (start: boolean) => mock(`obj("/org/freedesktop/login1").EmitSignal("org.freedesktop.login1.Manager", "PrepareForSleep", "b", [${start ? 'True' : 'False'}], dbus_interface="org.freedesktop.DBus.Mock")`),
    close: () => procs.forEach(stop),
  }
}

test('the real Linux helper reports the window in front, idle, the lock and sleep, every line valid, ending with a shutdown bye', { skip, timeout: 90_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  assert.deepEqual(missing, [])
  const w = await world()
  const helper = run(HELPER, ['--heartbeat-s', '1', '--idle-threshold-s', '2', '--reconcile-s', '1'], w.env)
  try {
    const lines = (): Line[] =>
      helper.out().split('\n').filter(Boolean).map((l, i) => {
        const r = parseLine(l)
        assert.ok(r.ok, `line ${i}: ${r.ok ? '' : r.reason + ' ' + r.detail}`)
        return r.line
      })
    const has = (pred: (l: Line) => boolean, what: string) => until(() => lines().some(pred), 15_000, () => `no ${what}:\n${helper.out()}${helper.err()}`)
    await has((l) => l.kind === 'heartbeat', 'heartbeat')
    const focusOn = (title: string) => (l: Line): l is Extract<Line, { kind: 'focus' }> => l.kind === 'focus' && l.obs.window.title === title
    w.window('Invoice draft')
    await has(focusOn('Invoice draft'), 'focus on the first window')
    w.window('Pricing memo')
    await has(focusOn('Pricing memo'), 'focus on the second window')
    w.xdotool('search', '--name', '^Invoice draft$', 'windowactivate', '--sync')
    // Each terminal is its own process, so the app changes with the window.
    await until(() => lines().filter(focusOn('Invoice draft')).length >= 2, 15_000, () => `no focus back on the first window:\n${helper.out()}`)
    assert.ok(lines().every((l) => l.kind !== 'focus' || l.obs.trigger === 'snapshot' || l.obs.app.identity_state === 'ok'), 'no moment with nothing in front while switching')
    w.xdotool('search', '--name', '^Invoice draft$', 'set_window', '--name', 'Invoice draft, final')
    await has((l) => focusOn('Invoice draft, final')(l) && l.obs.trigger === 'title_changed', 'the renamed title')
    const focus = lines().findLast((l) => l.kind === 'focus')!
    assert.ok(focus.kind === 'focus')
    assert.equal(focus.obs.app.identity_state, 'ok')
    assert.equal(path.basename(focus.obs.app.path ?? ''), 'xterm')
    assert.equal(focus.obs.app.app_id, focus.obs.app.path)
    assert.equal(focus.obs.app.engine, 'none', 'a program in /usr/bin that loads no web engine')
    assert.equal(focus.obs.app.registered_browser, false)
    assert.match(focus.obs.window.window ?? '', /^0x[0-9a-f]+$/)

    const sandbox = w.sandboxed('Sandboxed notes')
    await until(() => lines().some(focusOn('Sandboxed notes')), 15_000, () => `no focus on the sandboxed window: ${sandbox.err()}\n${helper.out()}`)
    const sandboxed = lines().findLast(focusOn('Sandboxed notes'))!
    assert.equal(sandboxed.obs.app.identity_state, 'ok', 'the app is its real process, not the ID it gave itself')
    assert.equal(path.basename(sandboxed.obs.app.path ?? ''), 'xterm')
    assert.ok((sandboxed.obs.app.pid ?? 0) > 1)
    w.xdotool('search', '--name', '^Invoice draft, final$', 'windowactivate', '--sync')
    await until(() => lines().findLast((l) => l.kind === 'focus')?.obs.window?.title === 'Invoice draft, final', 15_000, () => `no focus back:\n${helper.out()}`)

    await has((l) => l.kind === 'input' && l.obs.state === 'idle' && !l.obs.snapshot, 'idle after 2 s without input')
    w.xdotool('mousemove', '10', '10')
    await has((l) => l.kind === 'input' && l.obs.state === 'active' && !l.obs.snapshot, 'active on input')

    w.lock(true)
    await has((l) => l.kind === 'session' && l.obs.state === 'locked' && !l.obs.snapshot, 'locked')
    w.lock(false)
    await has((l) => l.kind === 'session' && l.obs.state === 'unlocked' && !l.obs.snapshot, 'unlocked')
    w.sleep(true)
    await has((l) => l.kind === 'power' && l.obs.state === 'sleep', 'sleep')
    w.sleep(false)
    await has((l) => l.kind === 'power' && l.obs.state === 'resume', 'resume')

    const before = lines().length
    helper.proc.stdin!.write('{"op":"snapshot"}\n')
    await until(() => lines().slice(before).some((l) => l.kind === 'input' && l.obs.snapshot), 15_000, () => `no snapshot:\n${helper.out()}`)
    assert.deepEqual(lines().slice(before).filter((l) => l.kind !== 'heartbeat').map((l) => l.kind), ['power', 'session', 'focus', 'input'], 'the display and the lock come first')
    const snap = lines().slice(before)
    assert.ok(snap.some((l) => l.kind === 'power' && l.obs.state === 'display_on' && l.obs.snapshot))
    assert.ok(snap.some((l) => l.kind === 'session' && l.obs.state === 'unlocked' && l.obs.snapshot))

    const hello = lines()[0]!
    assert.ok(hello.kind === 'hello')
    assert.equal(hello.obs.boot_identity, 'kernel')
    assert.ok(lines().every((l) => l.platform === 'linux'))
    assert.ok(lines().filter((l) => l.kind === 'heartbeat').every((l) => l.kind === 'heartbeat' && l.obs.registrations.focus && l.obs.registrations.session && l.obs.registrations.power))
    helper.proc.stdin!.write('{"op":"shutdown"}\n')
    assert.deepEqual(await Promise.race([helper.closed, sleep(5000).then(() => 'timeout')]), { code: 0, signal: null })
    assert.equal(lines().at(-1)?.kind, 'bye')
    assert.equal(helper.err().split('\n').filter(Boolean).filter((l) => !/^[a-z0-9_]+=\S+$/.test(l)).length, 0, 'stderr holds only diagnostic codes')
  } finally {
    stop(helper.proc)
    w.close()
  }
})

test('when the desktop entries cannot all be read, every app counts as a browser, so no list can keep its titles', { skip, timeout: 90_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  const w = await world()
  const data = tempDir('daylens-v2-linux-entries-')
  const locked = path.join(data, 'applications')
  mkdirSync(locked)
  chmodSync(locked, 0)
  w.window('Shopping list')
  await sleep(1000)
  const helper = run(HELPER, ['--heartbeat-s', '1'], { ...w.env, XDG_DATA_HOME: data })
  try {
    await until(() => helper.out().includes('Shopping list'), 15_000, () => `no focus:\n${helper.out()}${helper.err()}`)
    const focus = helper.out().split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.obs?.window?.title === 'Shopping list')
    assert.equal(focus.obs.app.identity_state, 'ok')
    assert.equal(focus.obs.app.registered_browser, true)
    assert.match(helper.err(), /^desktop_entries_incomplete=/m)
  } finally {
    stop(helper.proc)
    chmodSync(locked, 0o700)
    w.close()
  }
})

test('the capture service runs the real Linux helper and records the window in front with its title', { skip, timeout: 90_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  const w = await world()
  const data = tempDir('daylens-v2-linux-')
  w.window('Quarterly plan')
  await sleep(1000)
  const svc = run(process.execPath, [SERVICE, '--helper', HELPER, '--data-dir', data, '--deletion-stall-ms', 'Infinity', '--heartbeat-s', '1', '--tick-ms', '200'], w.env)
  try {
    await until(() => svc.err().includes('helper hello'), 20_000, () => `no helper hello:\n${svc.err()}`)
    await sleep(2500)
    process.kill(svc.proc.pid!, 'SIGTERM')
    assert.deepEqual(await Promise.race([svc.closed, sleep(10_000).then(() => 'timeout')]), { code: 0, signal: null })
    const log = svc.err()
    assert.match(log, /helper hello pid=\d+ accessibility=not_applicable/)
    assert.match(log, /helper bye reason=shutdown/)
    assert.doesNotMatch(log, /helper spawn failed|line rejected|helper exited/)
    const db = new Database(path.join(data, DB_FILE), { readonly: true })
    const titles = db.prepare(`SELECT title FROM observations WHERE kind = 'focus' AND title IS NOT NULL`).pluck().all()
    db.close()
    assert.ok(titles.includes('Quarterly plan'), `a terminal's title is kept: ${JSON.stringify(titles)}`)
  } finally {
    stop(svc.proc)
    w.close()
  }
})
