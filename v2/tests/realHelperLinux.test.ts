// The real Linux helper, started the way the app starts it, under a real X server and window manager (Xvfb and
// openbox) and a stand-in logind (python-dbusmock) on a private bus, and under Wayland with stand-ins, sway, and GNOME
// Shell and KWin with Daylens's own extension and script. Linux CI publishes the helper and installs these
// first, so there a missing piece fails; a run from source without them skips, and other platforms always skip.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { helperPath } from '../app/main/helperPath.ts'
import { setAddon } from '../app/main/waylandWindows.ts'
import { DB_FILE } from '../capture/store.ts'
import { parseLine, type Line } from '../capture/protocol.ts'
import { tempDir } from './support/tmp.ts'

const V2 = fileURLToPath(new URL('..', import.meta.url))
const HELPER = helperPath('linux', false, V2, '') ?? ''
const SERVICE = fileURLToPath(new URL('../capture/service.ts', import.meta.url))
const PLASMA = spawnSync('sh', ['-c', 'command -v kpackagetool6']).status === 0 ? '6' : '5'
const TOOLS = ['Xvfb', 'openbox', 'xdotool', 'xterm', 'xprop', 'dbus-daemon', 'dbus-send', 'unshare', 'sway', 'wtype', 'gnome-shell', 'gsettings', 'gdbus', 'kwin_wayland', `kpackagetool${PLASMA}`, `kwriteconfig${PLASMA}`]
const missing = process.platform !== 'linux' ? [] : [
  ...TOOLS.filter((t) => spawnSync('sh', ['-c', `command -v ${t}`]).status !== 0),
  ...(spawnSync('python3', ['-c', 'import dbusmock']).status === 0 ? [] : ['python3-dbusmock']),
  ...(spawnSync('python3', ['-c', 'import gi; gi.require_version("Gtk", "3.0"); from gi.repository import Gtk']).status === 0 ? [] : ['GTK 3 for Python']),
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

/** Processes started for one test, all stopped if setting them up fails. */
async function fixture<T>(build: (procs: ChildProcess[]) => Promise<T>): Promise<T> {
  const procs: ChildProcess[] = []
  try {
    return await build(procs)
  } catch (e) {
    procs.forEach(stop)
    throw e
  }
}

const MOCK = 'org.freedesktop.DBus.Mock'

/** One private bus standing in for both the system and the session bus, whose logind holds one session, c1. */
async function desktopBus(procs: ChildProcess[], base: NodeJS.ProcessEnv) {
  const address = `unix:path=${path.join(tempDir('daylens-v2-bus-'), 'bus')}`
  const env = { ...base, DBUS_SYSTEM_BUS_ADDRESS: address, DBUS_SESSION_BUS_ADDRESS: address, XDG_SESSION_ID: 'c1' }
  const mock = (code: string) => {
    const r = spawnSync('python3', ['-c', `import dbus\nb = dbus.bus.BusConnection("${address}")\nobj = lambda p, n="org.freedesktop.login1": b.get_object(n, p)\nMOCK = "${MOCK}"\n${code}`], { env, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`bus stand-in: ${r.stderr}`)
  }
  /** A stand-in service from python-dbusmock, once it answers. */
  const service = async (args: string[], probe: string) => {
    const p = run('python3', ['-m', 'dbusmock', ...args], env)
    procs.push(p.proc)
    await until(() => {
      try {
        mock(probe)
        return true
      } catch {
        return false
      }
    }, 10_000, () => `${args.join(' ')} did not start: ${p.err()}`)
  }
  let ours: ChildProcess[] = []
  const start = async () => {
    const from = procs.length
    const bus = run('dbus-daemon', ['--session', '--nofork', `--address=${address}`, '--print-address=1'])
    procs.push(bus.proc)
    await until(() => bus.out().includes('\n'), 10_000, () => `dbus-daemon did not start: ${bus.err()}`)
    await service(['--system', '--template', 'logind'], 'obj("/org/freedesktop/login1")')
    mock(`obj("/org/freedesktop/login1").AddSession("c1", "seat0", dbus.UInt32(${process.getuid!()}), "tester", True, dbus_interface=MOCK)`)
    ours = procs.slice(from)
  }
  await start()
  return {
    env,
    /** The bus and logind go away and come back, as when the system bus restarts. */
    dropBus: () => ours.forEach(stop),
    restoreBus: start,
    mock,
    service,
    lock: (locked: boolean) => mock(`obj("/org/freedesktop/login1/session/c1").SetLockedHint(${locked ? 'True' : 'False'}, dbus_interface="org.freedesktop.login1.Session")`),
    sleep: (start: boolean) => mock(`obj("/org/freedesktop/login1").EmitSignal("org.freedesktop.login1.Manager", "PrepareForSleep", "b", [${start ? 'True' : 'False'}], dbus_interface=MOCK)`),
    close: () => procs.forEach(stop),
  }
}

/** An X server with a window manager, on the stand-in bus. */
const world = () => fixture(async (procs) => {
  const xvfb = run('Xvfb', ['-displayfd', '1', '-screen', '0', '1280x800x24', '-nolisten', 'tcp'])
  procs.push(xvfb.proc)
  await until(() => /^\d+\n/.test(xvfb.out()), 10_000, () => `Xvfb did not start: ${xvfb.err()}`)
  const d = await desktopBus(procs, { ...process.env, WAYLAND_DISPLAY: '', DISPLAY: `:${xvfb.out().trim()}`, XDG_SESSION_TYPE: 'x11' })
  const env = d.env
  procs.push(run('openbox', [], env).proc)
  await until(() => spawnSync('xprop', ['-root', '_NET_SUPPORTING_WM_CHECK'], { env, encoding: 'utf8' }).stdout.includes('window id'), 10_000, () => 'openbox did not start')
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
  return { ...d, window, sandboxed, xdotool }
})

const WAYLAND = { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '', XDG_SESSION_TYPE: 'wayland' }

/** GNOME under Wayland, as far as the helper sees it: Mutter's idle monitor and display settings on the session bus. */
const gnome = () => fixture(async (procs) => {
  const d = await desktopBus(procs, WAYLAND)
  const idle = 'obj("/org/gnome/Mutter/IdleMonitor/Core", "org.gnome.Mutter.IdleMonitor")'
  const display = 'obj("/org/gnome/Mutter/DisplayConfig", "org.gnome.Mutter.DisplayConfig")'
  await d.service(['--session', 'org.gnome.Mutter.IdleMonitor', '/org/gnome/Mutter/IdleMonitor/Core', 'org.gnome.Mutter.IdleMonitor'], idle)
  d.mock(`o = ${idle}
o.AddProperty("org.gnome.Mutter.IdleMonitor", "Idle", dbus.UInt64(0), dbus_interface=MOCK)
o.AddMethods("org.gnome.Mutter.IdleMonitor", [
  ("GetIdletime", "", "t", "ret = self.props['org.gnome.Mutter.IdleMonitor']['Idle']"),
  ("AddIdleWatch", "t", "u", "ret = 7"),
  ("AddUserActiveWatch", "", "u", "ret = 8"),
  ("RemoveWatch", "u", "", ""),
], dbus_interface=MOCK)`)
  await d.service(['--session', 'org.gnome.Mutter.DisplayConfig', '/org/gnome/Mutter/DisplayConfig', 'org.gnome.Mutter.DisplayConfig'], display)
  d.mock(`${display}.AddProperty("org.gnome.Mutter.DisplayConfig", "PowerSaveMode", dbus.Int32(0), dbus_interface=MOCK)`)
  return {
    ...d,
    /** Sets the idle time and fires the watch Mutter would: 7 is the threshold watch, 8 the next input. */
    idle: (ms: number, watch: number) => d.mock(`o = ${idle}
o.UpdateProperties("org.gnome.Mutter.IdleMonitor", {"Idle": dbus.UInt64(${ms})}, dbus_interface=MOCK)
o.EmitSignal("org.gnome.Mutter.IdleMonitor", "WatchFired", "u", [dbus.UInt32(${watch})], dbus_interface=MOCK)`),
    powerSave: (mode: number) => d.mock(`${display}.UpdateProperties("org.gnome.Mutter.DisplayConfig", {"PowerSaveMode": dbus.Int32(${mode})}, dbus_interface=MOCK)`),
  }
})

/** A Wayland compositor with the idle protocol: sway with no screen or input devices, typed into with wtype. */
const sway = () => fixture(async (procs) => {
  const runtime = tempDir('daylens-v2-wayland-')
  chmodSync(runtime, 0o700)
  const config = path.join(runtime, 'config')
  writeFileSync(config, 'xwayland disable\n')
  const d = await desktopBus(procs, { ...WAYLAND, XDG_RUNTIME_DIR: runtime })
  const compositor = run('sway', ['-c', config], { ...d.env, WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1', WLR_RENDERER: 'pixman' })
  procs.push(compositor.proc)
  await until(() => readdirSync(runtime).some((f) => /^wayland-\d+$/.test(f)), 10_000, () => `sway did not start: ${compositor.err()}`)
  const env = { ...d.env, WAYLAND_DISPLAY: readdirSync(runtime).find((f) => /^wayland-\d+$/.test(f))! }
  return {
    ...d,
    env,
    type: (text: string) => {
      const r = spawnSync('wtype', [text], { env, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`wtype: ${r.stderr}`)
    },
  }
})

/** The helper's lines, each checked against the protocol. */
function linesOf(helper: ReturnType<typeof run>): () => Line[] {
  return () =>
    helper.out().split('\n').filter(Boolean).map((l, i) => {
      const r = parseLine(l)
      assert.ok(r.ok, `line ${i}: ${r.ok ? '' : r.reason + ' ' + r.detail}`)
      return r.line
    })
}

test('the real Linux helper reports the window in front, idle, the lock and sleep, every line valid, ending with a shutdown bye', { skip, timeout: 90_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  assert.deepEqual(missing, [])
  const w = await world()
  const helper = run(HELPER, ['--heartbeat-s', '1', '--idle-threshold-s', '2', '--reconcile-s', '1'], w.env)
  try {
    const lines = linesOf(helper)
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
    const snapshotDone = () => lines().slice(before).some((l) => l.kind === 'input' && l.obs.snapshot) && lines().slice(before).some((l) => l.kind === 'focus' && l.obs.trigger === 'snapshot')
    await until(snapshotDone, 15_000, () => `no snapshot:\n${helper.out()}`)
    const kinds = lines().slice(before).filter((l) => l.kind !== 'heartbeat').map((l) => l.kind)
    assert.deepEqual(kinds.slice(0, 2), ['power', 'session'], 'the display and the lock come first')
    assert.deepEqual([...kinds.slice(2)].sort(), ['focus', 'input'], 'then the window, from the resolver thread, and input')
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

test('when the bus to logind goes away the lock is unknown and sleep is over, and when it is back the lock is reported again', { skip, timeout: 90_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  const w = await world()
  const helper = run(HELPER, ['--heartbeat-s', '1', '--idle-threshold-s', '120', '--reconcile-s', '600'], w.env)
  try {
    const lines = linesOf(helper)
    const has = (pred: (l: Line) => boolean, what: string) => until(() => lines().some(pred), 15_000, () => `no ${what}:\n${helper.out()}${helper.err()}`)
    await has((l) => l.kind === 'session' && l.obs.state === 'unlocked' && l.obs.snapshot, 'session snapshot')
    w.sleep(true)
    await has((l) => l.kind === 'power' && l.obs.state === 'sleep', 'sleep')
    w.dropBus()
    await has((l) => l.kind === 'session' && l.obs.state === 'unknown' && l.obs.snapshot, 'the lock unknown once logind is gone')
    await has((l) => l.kind === 'power' && l.obs.state === 'resume', 'resume, since the helper is running')
    await has((l) => l.kind === 'heartbeat' && l.obs.registrations.session === false, 'a heartbeat without the lock')
    const lost = lines().length
    await w.restoreBus()
    await until(() => lines().slice(lost).some((l) => l.kind === 'session' && l.obs.state === 'unlocked' && l.obs.snapshot), 15_000, () => `no lock snapshot once logind is back:\n${helper.out()}${helper.err()}`)
    await until(() => lines().slice(lost).some((l) => l.kind === 'heartbeat' && l.obs.registrations.session === true), 15_000, () => `no heartbeat with the lock back:\n${helper.out()}${helper.err()}`)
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

/** Starts the helper on a Wayland desktop; ready and end check what every Wayland session shares: no window, ever. */
function waylandHelper(env: NodeJS.ProcessEnv, reconcileS: number) {
  const helper = run(HELPER, ['--heartbeat-s', '1', '--idle-threshold-s', '2', '--reconcile-s', String(reconcileS)], env)
  const lines = linesOf(helper)
  const has = (pred: (l: Line) => boolean, what: string) => until(() => lines().some(pred), 15_000, () => `no ${what}:\n${helper.out()}${helper.err()}`)
  const ready = async () => {
    await has((l) => l.kind === 'heartbeat', 'heartbeat')
    const heartbeat = lines().find((l) => l.kind === 'heartbeat')!
    assert.ok(heartbeat.kind === 'heartbeat')
    assert.deepEqual(heartbeat.obs.registrations, { focus: false, session: true, power: true }, 'no window to follow, the lock and sleep in place')
    assert.match(helper.err(), /^wayland_session=/m)
  }
  const end = async () => {
    assert.ok(lines().every((l) => l.kind !== 'focus'), 'no window is reported under Wayland')
    helper.proc.stdin!.write('{"op":"shutdown"}\n')
    assert.deepEqual(await Promise.race([helper.closed, sleep(5000).then(() => 'timeout')]), { code: 0, signal: null })
    assert.equal(lines().at(-1)?.kind, 'bye')
  }
  return { helper, lines, has, ready, end }
}

test('on GNOME under Wayland, the real helper reports idle and the display from GNOME, and the lock and sleep from logind', { skip, timeout: 90_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  const w = await gnome()
  // No reconcile during the test, so each change below can only have come from its signal.
  const h = waylandHelper(w.env, 600)
  try {
    await h.ready()
    const { lines, has } = h
    await has((l) => l.kind === 'input' && l.obs.snapshot, 'input snapshot')
    assert.ok(lines().some((l) => l.kind === 'power' && l.source === 'mutter' && l.obs.state === 'display_on' && l.obs.snapshot))
    assert.ok(lines().some((l) => l.kind === 'input' && l.source === 'mutter' && l.obs.state === 'active'))
    w.idle(3000, 7)
    await has((l) => l.kind === 'input' && l.obs.state === 'idle' && !l.obs.snapshot, 'idle when the threshold watch fires')
    const idle = lines().findLast((l) => l.kind === 'input')!
    assert.ok(idle.kind === 'input' && Math.abs(idle.t.wall_ms - 3000 - idle.obs.last_input_wall_ms) < 1000, 'the last input is the idle time back')
    w.idle(0, 8)
    await has((l) => l.kind === 'input' && l.obs.state === 'active' && !l.obs.snapshot, 'active on the next input')
    w.powerSave(3)
    await has((l) => l.kind === 'power' && l.obs.state === 'display_off' && !l.obs.snapshot, 'the display off')
    w.powerSave(0)
    await has((l) => l.kind === 'power' && l.obs.state === 'display_on' && !l.obs.snapshot, 'the display on')
    w.powerSave(-1)
    await has((l) => l.kind === 'power' && l.obs.state === 'display_unknown', 'the display unknown')
    assert.ok(lines().every((l) => l.kind !== 'power' || l.obs.state !== 'display_unknown' || l.obs.snapshot), 'a display that cannot be read is only ever a snapshot')
    w.lock(true)
    await has((l) => l.kind === 'session' && l.obs.state === 'locked', 'locked')
    w.lock(false)
    await has((l) => l.kind === 'session' && l.obs.state === 'unlocked' && !l.obs.snapshot, 'unlocked')
    w.sleep(true)
    await has((l) => l.kind === 'power' && l.obs.state === 'sleep', 'sleep')
    w.sleep(false)
    await has((l) => l.kind === 'power' && l.obs.state === 'resume', 'resume')
    await h.end()
  } finally {
    stop(h.helper.proc)
    w.close()
  }
})

test('on a Wayland desktop with the idle protocol (sway), the real helper reports idle from the compositor', { skip, timeout: 90_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  const w = await sway()
  const h = waylandHelper(w.env, 1)
  try {
    await h.ready()
    const { lines, has } = h
    await has((l) => l.kind === 'input' && l.obs.snapshot, 'input snapshot')
    assert.ok(lines().some((l) => l.kind === 'power' && l.obs.state === 'display_unknown' && l.obs.snapshot), 'sway\'s display state is not read')
    await has((l) => l.kind === 'input' && l.source === 'ext_idle' && l.obs.state === 'idle' && !l.obs.snapshot, 'idle after 2 s without input')
    w.type('x')
    await has((l) => l.kind === 'input' && l.obs.state === 'active' && !l.obs.snapshot, 'active on typing')
    const active = lines().findLast((l) => l.kind === 'input')!
    assert.ok(active.kind === 'input' && Math.abs(active.t.wall_ms - active.obs.last_input_wall_ms) < 1000, 'the input is now')
    await h.end()
  } finally {
    stop(h.helper.proc)
    w.close()
  }
})

/** A session bus, and the user's runtime folder, with nothing on them but what a test starts: no desktop and no logind. */
async function sessionBus(procs: ChildProcess[]) {
  const address = `unix:path=${path.join(tempDir('daylens-v2-bus-'), 'bus')}`
  const bus = run('dbus-daemon', ['--session', '--nofork', `--address=${address}`, '--print-address=1'])
  procs.push(bus.proc)
  await until(() => bus.out().includes('\n'), 10_000, () => `dbus-daemon did not start: ${bus.err()}`)
  const runtime = tempDir('daylens-v2-runtime-')
  chmodSync(runtime, 0o700)
  return { ...WAYLAND, XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: address, DBUS_SYSTEM_BUS_ADDRESS: address }
}

const bareBus = () => fixture(async (procs) => ({ env: await sessionBus(procs), procs, close: () => procs.forEach(stop) }))

const DESKTOP = path.join(V2, 'native', 'linux', 'desktop')

/** A Wayland compositor started headless on a fresh home, with Wayland windows opened from GTK. */
async function compositor(procs: ChildProcess[], desktop: string, start: (env: NodeJS.ProcessEnv) => Promise<void>) {
  const home = tempDir('daylens-v2-home-')
  const env = { ...(await sessionBus(procs)), HOME: home, XDG_DATA_HOME: path.join(home, 'data'), XDG_CONFIG_HOME: path.join(home, 'config'), XDG_CURRENT_DESKTOP: desktop }
  await start(env)
  const display = { ...env, WAYLAND_DISPLAY: 'wayland-0' }
  return {
    env: display,
    /** A window titled title; each line written to it is its next title, and ending its input closes it. */
    window: (title: string) => {
      const p = run('python3', ['-c', CLIENT, title], { ...display, GDK_BACKEND: 'wayland' })
      procs.push(p.proc)
      return p
    },
    close: () => procs.forEach(stop),
  }
}

const CLIENT = `import sys, gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, GLib
w = Gtk.Window(title=sys.argv[1])
w.show_all()
def line(source, condition):
    l = sys.stdin.readline()
    if not l:
        Gtk.main_quit()
        return False
    w.set_title(l.strip())
    return True
GLib.io_add_watch(sys.stdin, GLib.IO_IN | GLib.IO_HUP, line)
Gtk.main()`

/** GNOME Shell, headless, started after the extension was turned on, as at the next sign-in. Settings live in a file. */
const gnomeShell = () => fixture((procs) => compositor(procs, 'GNOME', async (env) => {
  env.GSETTINGS_BACKEND = 'keyfile'
  await setAddon('gnome', true, DESKTOP, env)
  const shell = run('gnome-shell', ['--headless', '--wayland', '--no-x11', '--virtual-monitor', '1280x800'], env)
  procs.push(shell.proc)
  // GNOME starts on the overview, where a new window is not focused, and shows it once its startup animation ends.
  const gdbus = (...args: string[]) => spawnSync('gdbus', ['call', '--session', '--dest', 'org.gnome.Shell', '--object-path', '/org/gnome/Shell', '--method', ...args], { env, encoding: 'utf8' })
  const overview = () => gdbus('org.freedesktop.DBus.Properties.Get', 'org.gnome.Shell', 'OverviewActive').stdout
  let closedSince = 0
  await until(() => {
    const state = overview()
    if (state.includes('true')) {
      gdbus('org.freedesktop.DBus.Properties.Set', 'org.gnome.Shell', 'OverviewActive', '<false>')
      closedSince = 0
    } else if (state.includes('false') && closedSince === 0) closedSince = Date.now()
    return closedSince > 0 && Date.now() - closedSince > 2000
  }, 30_000, () => `GNOME Shell did not start: ${shell.err().slice(-2000)}`)
}))

/** KWin, headless, with its scripting on the bus, so the script can be turned on while it runs. */
const kwin = () => fixture((procs) => compositor(procs, 'KDE', async (env) => {
  env.KDE_SESSION_VERSION = PLASMA
  const k = run('kwin_wayland', ['--virtual', '--no-lockscreen', '--socket', 'wayland-0', '--width', '1280', '--height', '800'], env)
  procs.push(k.proc)
  await until(() => spawnSync('dbus-send', ['--session', '--print-reply', '--dest=org.kde.KWin', '/Scripting', 'org.freedesktop.DBus.Introspectable.Introspect'], { env }).status === 0, 30_000, () => `KWin did not start: ${k.err().slice(-2000)}`)
}))

// One connection that calls the helper's Focus method, as a compositor's add-on would, under the process name given.
const REPORTER = `import ctypes, json, sys, dbus
ctypes.CDLL(None).prctl(15, sys.argv[2].encode(), 0, 0, 0)
bus = dbus.bus.BusConnection(sys.argv[1])
for line in sys.stdin:
    call = json.loads(line)
    try:
        bus.call_blocking('app.daylens.Capture1', '/app/daylens/Capture1', 'app.daylens.Capture1', 'Focus', call[0], call[1:])
        print('ok', flush=True)
    except dbus.DBusException as e:
        print(e.get_dbus_name(), flush=True)`

function reporter(env: NodeJS.ProcessEnv, name: string, procs: ChildProcess[]) {
  const p = run('python3', ['-c', REPORTER, env.DBUS_SESSION_BUS_ADDRESS!, name], env)
  procs.push(p.proc)
  /** The answer to one call: ok, or the D-Bus error's name. */
  const call = async (signature: string, ...args: (string | number)[]) => {
    const answered = p.out().split('\n').length
    p.proc.stdin!.write(JSON.stringify([signature, ...args]) + '\n')
    await until(() => p.out().split('\n').length > answered, 5000, () => `no answer: ${p.err()}`)
    return p.out().split('\n').at(-2)
  }
  return { call, focus: (window: string, appId: string, title: string, pid: number) => call('sssi', window, appId, title, pid), quit: () => p.proc.stdin!.end() }
}

test('under Wayland the helper takes the window in front from the compositor only, through the same resolver as X11', { skip, timeout: 90_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  const b = await bareBus()
  const helper = run(HELPER, ['--heartbeat-s', '1', '--idle-threshold-s', '120', '--reconcile-s', '600'], b.env)
  try {
    const lines = linesOf(helper)
    const has = (pred: (l: Line) => boolean, what: string) => until(() => lines().some(pred), 15_000, () => `no ${what}:\n${helper.out()}${helper.err()}`)
    await has((l) => l.kind === 'heartbeat', 'heartbeat')
    assert.ok(lines().filter((l) => l.kind === 'heartbeat').every((l) => l.kind === 'heartbeat' && !l.obs.registrations.focus), 'nothing reported yet, so no window is seen')
    const notes = run('sleep', ['600'])
    const mail = run('tail', ['-f', '/dev/null'])
    b.procs.push(notes.proc, mail.proc)

    assert.equal(await reporter(b.env, 'notes-app', b.procs).focus('7', 'org.example.Notes.desktop', 'Invoice draft', notes.proc.pid!), 'org.freedesktop.DBus.Error.AccessDenied', 'another program is refused')
    await until(() => /^compositor_call_refused=/m.test(helper.err()), 5000, () => helper.err())

    const shell = reporter(b.env, 'gnome-shell', b.procs)
    const gnome = shell.focus
    assert.equal(await shell.call('sssd', '7', 'org.example.Notes.desktop', 'Invoice draft', 1.5), 'org.freedesktop.DBus.Error.InvalidArgs')
    await until(() => /^compositor_call_invalid=/m.test(helper.err()), 5000, () => helper.err())
    assert.equal(await gnome('7', 'org.example.Notes.desktop', 'Invoice draft', notes.proc.pid!), 'ok')
    const focusOn = (title: string) => (l: Line): l is Extract<Line, { kind: 'focus' }> => l.kind === 'focus' && l.obs.window.title === title
    await has(focusOn('Invoice draft'), 'focus from GNOME Shell')
    const first = lines().find(focusOn('Invoice draft'))!
    assert.equal(first.source, 'gnome_shell')
    assert.equal(first.obs.trigger, 'app_changed')
    assert.equal(first.obs.window.window, '7')
    assert.equal(first.obs.app.identity_state, 'ok')
    assert.equal(first.obs.app.pid, notes.proc.pid)
    assert.equal(path.basename(first.obs.app.path ?? ''), 'sleep', 'the app is the process the compositor named, read from /proc')
    assert.equal(lines().filter((l) => l.kind === 'focus').length, 1, 'the refused call made no line')
    await has((l) => l.kind === 'heartbeat' && l.obs.registrations.focus, 'a heartbeat that sees windows')

    gnome('7', 'org.example.Notes.desktop', 'Invoice draft, final', notes.proc.pid!)
    await has((l) => focusOn('Invoice draft, final')(l) && l.obs.trigger === 'title_changed', 'the renamed title')

    await reporter(b.env, 'kwin_wayland', b.procs).focus('{0c1d}', 'org.example.Mail', 'Pricing memo', mail.proc.pid!)
    await has((l) => focusOn('Pricing memo')(l) && l.source === 'kwin' && l.obs.trigger === 'app_changed', 'focus from KWin')
    assert.equal(path.basename(lines().findLast(focusOn('Pricing memo'))!.obs.app.path ?? ''), 'tail')

    // Nothing in front for a moment while switching is not reported; once it lasts, it is.
    await gnome('', '', '', 0)
    await gnome('7', 'org.example.Notes.desktop', 'Invoice draft, final', notes.proc.pid!)
    await until(() => lines().filter(focusOn('Invoice draft, final')).length >= 2, 15_000, () => helper.out())
    assert.ok(lines().every((l) => l.kind !== 'focus' || l.obs.app.identity_state !== 'none'), 'no moment with nothing in front while switching')
    await gnome('', '', '', 0)
    await has((l) => l.kind === 'focus' && l.obs.app.identity_state === 'none' && l.obs.window.title_state === 'no_window', 'nothing in front')

    await gnome('7', 'org.example.Notes.desktop', 'Invoice draft, final', notes.proc.pid!)
    let before = lines().length
    helper.proc.stdin!.write('{"op":"snapshot"}\n')
    await until(() => lines().slice(before).some((l) => focusOn('Invoice draft, final')(l) && l.obs.trigger === 'snapshot' && l.source === 'gnome_shell'), 15_000, () => `no snapshot:\n${helper.out()}`)

    // The reporter leaves the bus: the window it reported is no longer in front, and no window is seen.
    before = lines().length
    shell.quit()
    await until(() => lines().slice(before).some((l) => l.kind === 'focus' && l.obs.app.identity_state === 'none' && l.source === 'gnome_shell'), 5000, () => `the window stayed in front:\n${helper.out()}`)
    await until(() => lines().slice(before).some((l) => l.kind === 'heartbeat' && !l.obs.registrations.focus), 5000, () => `windows still seen:\n${helper.out()}`)
    before = lines().length
    helper.proc.stdin!.write('{"op":"snapshot"}\n')
    await until(() => lines().slice(before).some((l) => l.kind === 'session' && l.obs.snapshot), 5000, () => helper.out())
    await sleep(500)
    assert.ok(lines().slice(before).every((l) => l.kind !== 'focus'), 'a snapshot repeats no window from a reporter that left')

    helper.proc.stdin!.write('{"op":"shutdown"}\n')
    assert.deepEqual(await Promise.race([helper.closed, sleep(5000).then(() => 'timeout')]), { code: 0, signal: null })
    assert.equal(lines().at(-1)?.kind, 'bye')
    assert.equal(helper.err().split('\n').filter(Boolean).filter((l) => !/^[a-z0-9_]+=\S+$/.test(l)).length, 0, 'stderr holds only diagnostic codes')
    assert.doesNotMatch(helper.err(), /Invoice|Pricing|example/)
    assert.match(helper.err(), /^compositor_reporter_left=/m)
  } finally {
    stop(helper.proc)
    b.close()
  }
})

/** The helper on a real compositor, started after the add-on and a window: the window in front, its title, nothing in
 * front once it closes, and, once the add-on is turned off outside Daylens, no window in front and none seen. */
async function realCompositor(c: Awaited<ReturnType<typeof gnomeShell>>, source: string, turnOn: () => Promise<void>, turnOff: () => Promise<void>) {
  await turnOn()
  const notes = c.window('Invoice draft')
  await sleep(1500)
  const helper = run(HELPER, ['--heartbeat-s', '1', '--idle-threshold-s', '120', '--reconcile-s', '600'], c.env)
  try {
    const lines = linesOf(helper)
    const has = (pred: (l: Line) => boolean, what: string, ms = 20_000) => until(() => lines().some(pred), ms, () => `no ${what}:\n${helper.out()}${helper.err()}`)
    const focusOn = (title: string) => (l: Line): l is Extract<Line, { kind: 'focus' }> => l.kind === 'focus' && l.obs.window.title === title
    // The add-on was running first; it reports to the helper once the helper is on the bus.
    await has(focusOn('Invoice draft'), `focus from ${source} within a few seconds of the helper starting`, 8000)
    const first = lines().find(focusOn('Invoice draft'))!
    assert.equal(first.source, source)
    assert.equal(first.obs.trigger, 'app_changed')
    assert.equal(first.obs.app.identity_state, 'ok')
    assert.equal(first.obs.app.pid, notes.proc.pid, 'the window\'s own process, from the compositor')
    assert.match(path.basename(first.obs.app.path ?? ''), /^python3/)
    await has((l) => l.kind === 'heartbeat' && l.obs.registrations.focus, 'a heartbeat that sees windows')
    notes.proc.stdin!.write('Invoice draft, final\n')
    await has((l) => focusOn('Invoice draft, final')(l) && l.obs.trigger === 'title_changed' && l.source === source, 'the renamed title')
    notes.proc.stdin!.end()
    await has((l) => l.kind === 'focus' && l.obs.app.identity_state === 'none' && l.source === source, 'nothing in front once the window closed')

    const memo = c.window('Pricing memo')
    await has(focusOn('Pricing memo'), 'focus on the second window')
    const before = lines().length
    await turnOff()
    await until(() => lines().slice(before).some((l) => l.kind === 'focus' && l.obs.app.identity_state === 'none'), 35_000, () => `the window stayed in front once the add-on stopped:\n${helper.out()}`)
    await until(() => lines().slice(before).some((l) => l.kind === 'heartbeat' && !l.obs.registrations.focus), 35_000, () => `windows still seen once the add-on stopped:\n${helper.out()}`)
    memo.proc.stdin!.end()
    helper.proc.stdin!.write('{"op":"shutdown"}\n')
    assert.deepEqual(await Promise.race([helper.closed, sleep(5000).then(() => 'timeout')]), { code: 0, signal: null })
    assert.equal(lines().at(-1)?.kind, 'bye')
    assert.equal(helper.err().split('\n').filter(Boolean).filter((l) => !/^[a-z0-9_]+=\S+$/.test(l)).length, 0, 'stderr holds only diagnostic codes')
    assert.doesNotMatch(helper.err(), /compositor_call_refused|compositor_call_invalid/)
    return lines()
  } finally {
    stop(helper.proc)
    c.close()
  }
}

test('on GNOME Shell under Wayland, the extension Daylens installs reports the window in front to the real helper started after it', { skip, timeout: 120_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  const c = await gnomeShell()
  const lines = await realCompositor(c, 'gnome_shell', async () => {}, () => setAddon('gnome', false, DESKTOP, c.env))
  assert.ok(lines.some((l) => l.kind === 'input' && l.source === 'mutter'), 'idle from the same GNOME')
})

test('on KWin under Wayland, the script Daylens installs starts at once and reports the window in front to the real helper started after it', { skip, timeout: 120_000 }, async () => {
  assert.ok(existsSync(HELPER), `no published helper at ${HELPER}`)
  const c = await kwin()
  await realCompositor(c, 'kwin', () => setAddon('kde', true, DESKTOP, c.env), () => setAddon('kde', false, DESKTOP, c.env))
})
