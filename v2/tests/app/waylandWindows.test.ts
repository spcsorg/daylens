import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// The module's commands and file system, faked: each command answers from `answers` and every call is kept.
interface World {
  calls: string[]
  files: Set<string>
  answers: Record<string, string>
  failing: string | null
  script: string
}
const world: World = { calls: [], files: new Set(), answers: {}, failing: null, script: '' }
;(globalThis as { waylandWorld?: World }).waylandWorld = world
const fakes: Record<string, string> = {
  'node:child_process': `
    const w = globalThis.waylandWorld
    export const execFileSync = () => { throw new Error('every GNOME version is given') }
    export function execFile(command, args, options, done) {
      const line = [command, ...args].join(' ')
      w.calls.push(line)
      setImmediate(() => {
        if (w.failing && line.startsWith(w.failing)) return done(new Error('failed'), '', 'failed')
        if (args.includes('--install') || args.includes('--upgrade')) w.files.add(w.script)
        if (args.includes('--remove')) w.files.delete(w.script)
        done(null, w.answers[line] ?? '', '')
      })
    }
  `,
  'node:fs': `
    const w = globalThis.waylandWorld
    export const existsSync = (p) => w.files.has(p)
    export const cpSync = (from, to) => {
      w.calls.push('cp ' + from + ' ' + to)
      if (w.failing === 'cp') throw new Error('failed')
      w.files.add(to)
    }
    export const rmSync = (p) => { w.calls.push('rm ' + p); w.files.delete(p) }
  `,
}
registerHooks({
  resolve(specifier, context, next) {
    return Object.hasOwn(fakes, specifier) && context.parentURL?.endsWith('/waylandWindows.ts') ? { url: `fake:${specifier}`, shortCircuit: true } : next(specifier, context)
  },
  load(url, context, next) {
    return url.startsWith('fake:') ? { format: 'module', source: fakes[url.slice(5)], shortCircuit: true } : next(url, context)
  },
})
const { addonOn, setAddon, waylandDesktop } = await import('../../app/main/waylandWindows.ts')

const HOME = '/home/tester'
const SOURCE = '/opt/Daylens/resources/desktop'
const EXT = `${HOME}/.local/share/gnome-shell/extensions/capture@daylens.app`
const SCRIPT = `${HOME}/.local/share/kwin/scripts/daylens-capture`
world.script = SCRIPT

function reset(answers: Record<string, string> = {}): void {
  world.calls = []
  world.files = new Set()
  world.answers = answers
  world.failing = null
}

test('the switch is offered only in a Wayland session on GNOME 45 or later, or KDE', () => {
  const gnome46 = () => 'GNOME Shell 46.0\n'
  assert.equal(waylandDesktop({ XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }, gnome46), 'gnome')
  assert.equal(waylandDesktop({ XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' }, () => 'GNOME Shell 45.beta\n'), 'gnome')
  assert.equal(waylandDesktop({ XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' }, () => 'GNOME Shell 44.9\n'), null, 'the extension can\'t load before GNOME 45')
  assert.equal(waylandDesktop({ XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' }, () => null), null, 'a version that can\'t be read')
  assert.equal(waylandDesktop({ WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'KDE' }), 'kde')
  assert.equal(waylandDesktop({ XDG_SESSION_TYPE: 'x11', XDG_CURRENT_DESKTOP: 'GNOME' }, gnome46), null, 'on X11 windows are seen without it')
  assert.equal(waylandDesktop({ XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'sway' }), null)
  assert.equal(waylandDesktop({ XDG_SESSION_TYPE: 'wayland' }), null)
})

test('on GNOME, turning it on copies the extension into the user\'s extensions and enables it for the next sign-in', async () => {
  reset({
    'gsettings get org.gnome.shell enabled-extensions': "['other@example.org']\n",
    'gsettings get org.gnome.shell disabled-extensions': "['capture@daylens.app', 'old@example.org']\n",
  })
  const env = { HOME, XDG_SESSION_TYPE: 'wayland', XDG_CURRENT_DESKTOP: 'GNOME' }
  assert.equal(addonOn('gnome', env), false)
  await setAddon('gnome', true, SOURCE, env)
  assert.deepEqual(world.calls, [
    `rm ${EXT}`,
    `cp ${SOURCE}/gnome-shell/capture@daylens.app ${EXT}`,
    'gsettings get org.gnome.shell enabled-extensions',
    "gsettings set org.gnome.shell enabled-extensions ['other@example.org', 'capture@daylens.app']",
    'gsettings get org.gnome.shell disabled-extensions',
    "gsettings set org.gnome.shell disabled-extensions ['old@example.org']",
  ])
  assert.equal(addonOn('gnome', env), true)
})

test('on GNOME, turning it off disables the extension and removes it', async () => {
  reset({ 'gsettings get org.gnome.shell enabled-extensions': "['capture@daylens.app']\n", 'gsettings get org.gnome.shell disabled-extensions': '@as []\n' })
  world.files.add(`/data/gnome-shell/extensions/capture@daylens.app`)
  const env = { HOME, XDG_DATA_HOME: '/data' }
  await setAddon('gnome', false, SOURCE, env)
  assert.deepEqual(world.calls, [
    'gsettings get org.gnome.shell enabled-extensions',
    'gsettings set org.gnome.shell enabled-extensions []',
    'rm /data/gnome-shell/extensions/capture@daylens.app',
  ])
  assert.equal(addonOn('gnome', env), false)
})

test('on KDE, the script is installed, enabled and loaded at once with the tools of the running Plasma', async () => {
  reset()
  await setAddon('kde', true, SOURCE, { HOME, KDE_SESSION_VERSION: '6' })
  assert.deepEqual(world.calls, [
    `kpackagetool6 --type KWin/Script --install ${SOURCE}/kwin/daylens-capture`,
    'kwriteconfig6 --file kwinrc --group Plugins --key daylens-captureEnabled true',
    `${scripting}.loadScript string:${SCRIPT}/contents/code/main.js string:daylens-capture`,
    `${scripting}.start`,
  ])
  reset()
  world.files.add(SCRIPT)
  assert.equal(addonOn('kde', { HOME }), true)
  await setAddon('kde', true, SOURCE, { HOME, KDE_SESSION_VERSION: '5' })
  assert.equal(world.calls[0], `kpackagetool5 --type KWin/Script --upgrade ${SOURCE}/kwin/daylens-capture`, 'an installed copy is replaced')
  reset()
  await setAddon('kde', false, SOURCE, { HOME, KDE_SESSION_VERSION: '5' })
  assert.deepEqual(world.calls, [
    'kwriteconfig5 --file kwinrc --group Plugins --key daylens-captureEnabled false',
    `${scripting}.unloadScript string:daylens-capture`,
    'kpackagetool5 --type KWin/Script --remove daylens-capture',
  ])
})

const scripting = 'dbus-send --session --print-reply --type=method_call --dest=org.kde.KWin /Scripting org.kde.kwin.Scripting'
const GNOME_ON = ['cp', 'gsettings get org.gnome.shell enabled-extensions', 'gsettings set org.gnome.shell enabled-extensions', 'gsettings get org.gnome.shell disabled-extensions', 'gsettings set org.gnome.shell disabled-extensions']
const KDE_ON = ['kpackagetool5', 'kwriteconfig5', `${scripting}.loadScript`, `${scripting}.start`]

test('a step that fails while turning it on undoes the others, so the switch never shows on for an add-on that isn\'t', async () => {
  for (const [desktop, steps] of [['gnome', GNOME_ON], ['kde', KDE_ON]] as const)
    for (const step of steps) {
      reset({ 'gsettings get org.gnome.shell enabled-extensions': '@as []\n', 'gsettings get org.gnome.shell disabled-extensions': "['capture@daylens.app']\n" })
      world.failing = step
      await assert.rejects(setAddon(desktop, true, SOURCE, { HOME, KDE_SESSION_VERSION: '5' }), `${desktop}: ${step}`)
      assert.equal(addonOn(desktop, { HOME }), false, `${desktop}: off after ${step} failed`)
    }
  reset({ 'gsettings get org.gnome.shell enabled-extensions': "['other@example.org', 'capture@daylens.app']\n" })
  world.failing = 'gsettings get org.gnome.shell disabled-extensions'
  await assert.rejects(setAddon('gnome', true, SOURCE, { HOME }))
  assert.deepEqual(world.calls.slice(-3), ['gsettings get org.gnome.shell enabled-extensions', "gsettings set org.gnome.shell enabled-extensions ['other@example.org']", `rm ${EXT}`])
})

test('turning it off tries every step, removes what it can, then reports the failure', async () => {
  reset()
  world.files.add(SCRIPT)
  world.failing = 'kwriteconfig5'
  await assert.rejects(setAddon('kde', false, SOURCE, { HOME, KDE_SESSION_VERSION: '5' }))
  assert.deepEqual(world.calls, [
    'kwriteconfig5 --file kwinrc --group Plugins --key daylens-captureEnabled false',
    `${scripting}.unloadScript string:daylens-capture`,
    'kpackagetool5 --type KWin/Script --remove daylens-capture',
  ])
  assert.equal(addonOn('kde', { HOME }), false)
  reset()
  world.files.add(EXT)
  world.failing = 'gsettings'
  await assert.rejects(setAddon('gnome', false, SOURCE, { HOME }))
  assert.equal(addonOn('gnome', { HOME }), false)
})

test('a second change waits for the first, so a quick double toggle can\'t interleave', async () => {
  reset()
  await Promise.all([setAddon('kde', true, SOURCE, { HOME }), setAddon('kde', false, SOURCE, { HOME })])
  assert.deepEqual(world.calls.map((c) => c.split(' ').slice(0, 2).join(' ')), [
    'kpackagetool5 --type', 'kwriteconfig5 --file', 'dbus-send --session', 'dbus-send --session',
    'kwriteconfig5 --file', 'dbus-send --session', 'kpackagetool5 --type',
  ])
})
