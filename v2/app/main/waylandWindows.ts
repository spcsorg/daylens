// Under Wayland no app can see which window is in front. GNOME Shell's extension or KWin's script, shipped with Daylens
// (native/linux/desktop), tells the capture helper; this installs and removes them, off unless the user turns them on.
import { execFile, execFileSync } from 'node:child_process'
import { cpSync, existsSync, rmSync } from 'node:fs'
// Linux only, so its paths are POSIX paths wherever it is tested.
import { posix as path } from 'node:path'

export type WaylandDesktop = 'gnome' | 'kde'

const UUID = 'capture@daylens.app'
const SCRIPT = 'daylens-capture'

let gnomeVersion: string | null | undefined
function readGnomeVersion(): string | null {
  if (gnomeVersion === undefined) {
    try {
      gnomeVersion = execFileSync('gnome-shell', ['--version'], { encoding: 'utf8', timeout: 2000 })
    } catch {
      gnomeVersion = null
    }
  }
  return gnomeVersion
}

/** The desktop whose add-on can show Daylens the window in front: a Wayland session on KDE, or on GNOME 45 or later
 * (the first to load the extension's kind of module), else null. */
export function waylandDesktop(env: NodeJS.ProcessEnv = process.env, gnomeShellVersion: () => string | null = readGnomeVersion): WaylandDesktop | null {
  if (env.XDG_SESSION_TYPE !== 'wayland' && !env.WAYLAND_DISPLAY) return null
  const desktops = (env.XDG_CURRENT_DESKTOP ?? '').split(':')
  if (desktops.includes('KDE')) return 'kde'
  return desktops.includes('GNOME') && Number(/GNOME Shell (\d+)/.exec(gnomeShellVersion() ?? '')?.[1] ?? 0) >= 45 ? 'gnome' : null
}

function installed(desktop: WaylandDesktop, env: NodeJS.ProcessEnv): string {
  const data = env.XDG_DATA_HOME || path.join(env.HOME ?? '', '.local', 'share')
  return desktop === 'gnome' ? path.join(data, 'gnome-shell', 'extensions', UUID) : path.join(data, 'kwin', 'scripts', SCRIPT)
}

export function addonOn(desktop: WaylandDesktop, env: NodeJS.ProcessEnv = process.env): boolean {
  return existsSync(installed(desktop, env))
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => execFile(command, args, { env, timeout: 10_000 }, (err, out) => (err ? reject(err) : resolve(String(out)))))
}

// gsettings prints a list of strings as ['a', 'b'], or @as [] when empty; extension UUIDs hold no quotes.
async function editList(key: string, change: (list: string[]) => string[], env: NodeJS.ProcessEnv): Promise<void> {
  const list = [...(await run('gsettings', ['get', 'org.gnome.shell', key], env)).matchAll(/'([^']*)'/g)].map((m) => m[1]!)
  const next = change(list)
  if (next.length !== list.length || next.some((v, i) => v !== list[i])) await run('gsettings', ['set', 'org.gnome.shell', key, `[${next.map((v) => `'${v}'`).join(', ')}]`], env)
}

function steps(desktop: WaylandDesktop, source: string, env: NodeJS.ProcessEnv): { on: (() => Promise<unknown>)[]; off: (() => Promise<unknown>)[] } {
  const target = installed(desktop, env)
  const remove = async () => rmSync(target, { recursive: true, force: true })
  if (desktop === 'gnome')
    return {
      on: [
        async () => {
          await remove()
          cpSync(path.join(source, 'gnome-shell', UUID), target, { recursive: true })
        },
        // GNOME loads an extension installed while it runs only at the next sign-in.
        () => editList('enabled-extensions', (l) => (l.includes(UUID) ? l : [...l, UUID]), env),
        () => editList('disabled-extensions', (l) => l.filter((u) => u !== UUID), env),
      ],
      off: [() => editList('enabled-extensions', (l) => l.filter((u) => u !== UUID), env), remove],
    }
  const plasma = env.KDE_SESSION_VERSION === '6' ? '6' : '5'
  const enable = (value: boolean) => run(`kwriteconfig${plasma}`, ['--file', 'kwinrc', '--group', 'Plugins', '--key', `${SCRIPT}Enabled`, String(value)], env)
  // kwinrc decides which scripts KWin loads when it starts. While it runs, it loads one only when told where it is, and
  // keeps one kwinrc disables until it is unloaded.
  const scripting = (...args: string[]) => run('dbus-send', ['--session', '--print-reply', '--type=method_call', '--dest=org.kde.KWin', '/Scripting', ...args], env)
  return {
    on: [
      () => run(`kpackagetool${plasma}`, ['--type', 'KWin/Script', existsSync(target) ? '--upgrade' : '--install', path.join(source, 'kwin', SCRIPT)], env),
      () => enable(true),
      () => scripting('org.kde.kwin.Scripting.loadScript', `string:${path.join(target, 'contents', 'code', 'main.js')}`, `string:${SCRIPT}`),
      () => scripting('org.kde.kwin.Scripting.start'),
    ],
    off: [() => enable(false), () => scripting('org.kde.kwin.Scripting.unloadScript', `string:${SCRIPT}`), () => run(`kpackagetool${plasma}`, ['--type', 'KWin/Script', '--remove', SCRIPT], env)],
  }
}

// Every step is tried, so as much as can be is removed; the first failure is reported.
async function undo(off: (() => Promise<unknown>)[]): Promise<void> {
  let failed: unknown = null
  for (const step of off) await step().catch((e: unknown) => (failed ??= e))
  if (failed) throw failed
}

let queue: Promise<unknown> = Promise.resolve()

/** Installs and enables the desktop's add-on from source (the folder native/linux/desktop ships as), or disables and
 * removes it. A failure turning it on undoes what was done. Changes run one at a time. */
export function setAddon(desktop: WaylandDesktop, on: boolean, source: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const change = async () => {
    const s = steps(desktop, source, env)
    if (!on) return undo(s.off)
    try {
      for (const step of s.on) await step()
    } catch (e) {
      await undo(s.off).catch(() => {})
      throw e
    }
  }
  const next = queue.then(change)
  queue = next.catch(() => {})
  return next
}
