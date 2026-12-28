// The parts of the shell that differ on Windows, with Electron faked: the startup entry, the tray and the .exe's icon.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

interface World {
  login: { openAtLogin: boolean; executableWillLaunchAtLogin: boolean }
  set: unknown[]
  icons: string[]
  template: boolean
  menu: { label?: string; accelerator?: string }[]
  click?: () => void
}
const world: World = { login: { openAtLogin: true, executableWillLaunchAtLogin: true }, set: [], icons: [], template: false, menu: [] }
;(globalThis as { shellWorld?: World }).shellWorld = world
const electron = `
  const w = globalThis.shellWorld
  export const app = {
    isPackaged: true,
    getAppPath: () => process.cwd(),
    getLoginItemSettings: () => w.login,
    setLoginItemSettings: (o) => { w.set.push(o) },
  }
  const image = { resize: () => image, toPNG: () => Buffer.alloc(0), addRepresentation() {}, setTemplateImage() { w.template = true } }
  export const nativeImage = { createFromPath: (p) => { w.icons.push(p); return image }, createEmpty: () => image }
  export const Menu = { buildFromTemplate: (items) => { w.menu = items; return items } }
  export const dialog = {}
  export class Tray {
    setToolTip() {}
    setIgnoreDoubleClickEvents() {}
    popUpContextMenu() {}
    on(event, f) { if (event === 'click') w.click = f }
  }
`
registerHooks({
  resolve: (specifier, context, next) => (specifier === 'electron' ? { url: 'fake:electron', shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => (url === 'fake:electron' ? { format: 'module', source: electron, shortCircuit: true } : next(url, context)),
})
Object.defineProperty(process, 'platform', { value: 'win32' })
Object.defineProperty(process, 'resourcesPath', { value: '/Daylens/resources' })
const { openedAtLogin, opensAtLogin, setOpensAtLogin } = await import('../../app/main/loginItem.ts')
const { createTray } = await import('../../app/main/tray.ts')
const { onboarding } = await import('../../app/main/ipc/onboarding.ts')

test('Windows’ startup entry says it opened Daylens, so the window stays closed at login and opens any other time', (t) => {
  const argv = process.argv
  t.after(() => (process.argv = argv))
  setOpensAtLogin(true)
  assert.deepEqual(world.set, [{ openAtLogin: true, args: ['--at-login'] }])
  assert.equal(openedAtLogin(), false)
  process.argv = [...argv, ...(world.set[0] as { args: string[] }).args]
  assert.equal(openedAtLogin(), true)
})

test('any entry that will run reads as on, whichever version wrote it, and one turned off in Task Manager as off', () => {
  world.login = { openAtLogin: false, executableWillLaunchAtLogin: true }
  assert.equal(opensAtLogin(), true)
  world.login = { openAtLogin: true, executableWillLaunchAtLogin: false }
  assert.equal(opensAtLogin(), false)
})

test('finishing onboarding rewrites an entry an earlier version left, which would open the window at every login', async () => {
  world.login = { openAtLogin: false, executableWillLaunchAtLogin: true }
  world.set = []
  await onboarding.onboarded({ savePrefs() {}, pushShell() {} } as never, { a: 'onboarded' } as never)
  assert.deepEqual(world.set, [{ openAtLogin: true, args: ['--at-login'] }])
})

test('the Windows tray shows the app’s color icon, and Quit names no Mac shortcut', async () => {
  createTray({ now: async () => ({ title: 'Daylens', summary: '', paused: null, asking: 0 }), update: () => false } as unknown as Parameters<typeof createTray>[0])
  assert.match(world.icons.join(), /icon-small\.png$/)
  assert.equal(world.template, false)
  world.click!()
  await new Promise((r) => setImmediate(r))
  assert.equal(world.menu.at(-1)!.label, 'Quit Daylens')
  assert.equal(world.menu.at(-1)!.accelerator, undefined)
})

test('the .exe’s icon holds a 32 px bitmap, the only one the day can draw for Daylens itself', () => {
  const ico = readFileSync(new URL('../../../build/icon.ico', import.meta.url))
  const entries = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => 6 + 16 * i)
  const at32 = entries.find((e) => ico[e] === 32)
  assert.ok(at32)
  // A bitmap opens with its 40-byte header; a PNG, with its signature.
  assert.equal(ico.readUInt32LE(ico.readUInt32LE(at32 + 12)), 40)
})
