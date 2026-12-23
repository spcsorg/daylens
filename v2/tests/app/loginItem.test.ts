// Open at login on macOS, with Electron faked: a login item switched off in System Settings is offered there, not refused.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

interface World {
  login: { status: string; openAtLogin: boolean; executableWillLaunchAtLogin: boolean }
  // What macOS makes of the next request: approved, or waiting for the person in Login Items.
  next: 'enabled' | 'requires-approval'
  opened: string[]
  pushed: number
}
const world: World = { login: { status: 'not-registered', openAtLogin: false, executableWillLaunchAtLogin: false }, next: 'enabled', opened: [], pushed: 0 }
;(globalThis as { loginWorld?: World }).loginWorld = world
const electron = `
  const w = globalThis.loginWorld
  export const app = {
    isPackaged: false,
    getAppPath: () => process.cwd(),
    getLoginItemSettings: () => w.login,
    setLoginItemSettings: ({ openAtLogin }) => {
      const status = openAtLogin ? w.next : 'not-registered'
      w.login = { status, openAtLogin: status === 'enabled', executableWillLaunchAtLogin: false }
    },
  }
  export const shell = { openExternal: async (url) => { w.opened.push(url) } }
  export const dialog = {}
  export const nativeTheme = {}
`
registerHooks({
  resolve: (specifier, context, next) => (specifier === 'electron' ? { url: 'fake:electron', shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => (url === 'fake:electron' ? { format: 'module', source: electron, shortCircuit: true } : next(url, context)),
})
Object.defineProperty(process, 'platform', { value: 'darwin' })
Object.defineProperty(process, 'resourcesPath', { value: '/Applications/Daylens.app/Contents/Resources' })

const { opensAtLogin } = await import('../../app/main/loginItem.ts')
const { settings } = await import('../../app/main/ipc/settings.ts')
const ctx = { pushShell: () => void world.pushed++ } as unknown as Parameters<typeof settings.login_item>[0]

test('turning on open at login that macOS holds for approval offers Login Items instead of failing', async () => {
  world.next = 'requires-approval'
  assert.deepEqual(await settings.login_item(ctx, { a: 'login_item', on: true }), { ok: true })
  assert.equal(opensAtLogin(), 'approval')
  assert.equal(world.pushed, 1)
  assert.deepEqual(await settings.open_login_items(ctx, { a: 'open_login_items' }), { ok: true })
  assert.deepEqual(world.opened, ['x-apple.systempreferences:com.apple.LoginItems-Settings.extension'])
})

test('open at login that macOS allows turns on and off', async () => {
  world.next = 'enabled'
  assert.deepEqual(await settings.login_item(ctx, { a: 'login_item', on: true }), { ok: true })
  assert.equal(opensAtLogin(), true)
  assert.deepEqual(await settings.login_item(ctx, { a: 'login_item', on: false }), { ok: true })
  assert.equal(opensAtLogin(), false)
})

test('Login Items that won’t open say so', async () => {
  const shell = (await import('electron')).shell as { openExternal: (url: string) => Promise<void> }
  const open = shell.openExternal
  shell.openExternal = async () => { throw new Error('no handler') }
  try {
    assert.deepEqual(await settings.open_login_items(ctx, { a: 'open_login_items' }), { ok: false, error: 'login_items_unopened' })
  } finally {
    shell.openExternal = open
  }
})
