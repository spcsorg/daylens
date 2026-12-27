// Launches Daylens on the pricing world at the fixtures' test time, in its own throwaway folder: the packaged test build
// DAYLENS_E2E_APP names, or from source after `npm run app:build`.
import { _electron, expect, type ConsoleMessage, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { rmSync } from 'node:fs'
import { makeWorld, source, testWindow, type World, type WorldOptions } from '../app/tools/world.ts'
import fixtures from './fixtures.json' with { type: 'json' }

export interface Daylens {
  app: ElectronApplication
  window: Page
  world: World
  // The window's console errors and uncaught exceptions, from the moment it opened until taken.
  errors: string[]
  // What the app wrote to its own error output. Why it refused a request is said only there.
  output: string[]
}

// An app with no icon is answered 404 by design and drawn with the fallback; any other resource that fails to load is an
// error.
const isError = (m: ConsoleMessage) => m.type() === 'error' && !(m.location().url.startsWith('daylens-icon://') && m.text().includes('status of 404'))
const logged = (m: ConsoleMessage) => `console: ${m.text()} (${m.location().url})`
const uncaught = (e: Error) => `uncaught: ${e.message}`

export async function launch(o: Omit<WorldOptions, 'now' | 'zone'> = {}, prepare?: (world: World) => void, args?: string[]): Promise<Daylens> {
  const world = makeWorld({ ...o, now: fixtures.now, zone: fixtures.zone })
  try {
    prepare?.(world)
    return await open(world, args)
  } catch (err) {
    rmSync(world.root, { recursive: true, force: true })
    throw err
  }
}

// Daylens on a world that already exists, as when it's opened again after quitting.
export async function open(world: World, args?: string[]): Promise<Daylens> {
  const packaged = process.env.DAYLENS_E2E_APP
  let app: ElectronApplication | undefined
  try {
    // Without chromiumSandbox Playwright adds --no-sandbox on Linux.
    app = await _electron.launch({ ...(packaged ? { executablePath: packaged, args } : { args: args ?? source().args }), env: { ...world.env, ...testWindow() } as Record<string, string>, timezoneId: world.env.TZ, locale: fixtures.locale, chromiumSandbox: true })
    const output: string[] = []
    app.process().stderr?.on('data', (chunk: Buffer) => output.push(String(chunk)))
    const errors: string[] = []
    // What came before the window was ready is only in its buffer, and until the buffer is read an error can arrive both ways.
    let seen: Set<string> | undefined = new Set()
    const note = (key: string, text: string) => {
      if (seen?.has(key)) return
      seen?.add(key)
      errors.push(text)
    }
    app.context().on('console', (m) => void (isError(m) && note(`${m.timestamp()} ${logged(m)}`, logged(m))))
    app.context().on('weberror', (e) => note(`${e.error().stack}`, uncaught(e.error())))
    const window = await app.firstWindow()
    // The desktop in front can have changed while the app was starting.
    testWindow()
    for (const m of await window.consoleMessages()) if (isError(m)) note(`${m.timestamp()} ${logged(m)}`, logged(m))
    for (const e of await window.pageErrors()) note(`${e.stack}`, uncaught(e))
    seen = undefined
    return { app, window, world, errors, output }
  } catch (err) {
    await app?.close().catch(() => {})
    throw err
  }
}

export async function close(d: Daylens): Promise<void> {
  await d.app.close()
  // On Windows the capture service can still hold a file for a moment after the app has closed.
  rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
}

// Only source tests opt into the sign-in screens. No code is sent and no session is created.
export async function welcomeSignIn(d: Daylens): Promise<void> {
  if (process.env.DAYLENS_E2E_APP) throw new Error('Welcome sign-in fixtures require a source launch')
  await d.window.addInitScript(() => {
    Object.assign(window, {
      daylensTestWelcomeAuth: {
        async send(email: string) {
          if (!email) throw new Error('missing email')
        },
        async verify(code: string) {
          if (code !== '424242') throw new Error('invalid')
        },
      },
    })
  })
  await d.window.reload()
}

// The window's content at the fixtures' size, or the one given, measured from inside the page.
export async function sized(d: Daylens, { width, height } = fixtures.window): Promise<void> {
  // macOS can restore the launch size while the window is first appearing.
  await expect.poll(() => d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(true)
  await expect.poll(async () => {
    await d.app.evaluate(({ BrowserWindow }, s) => {
      const win = BrowserWindow.getAllWindows()[0]!
      const [w, h] = win.getContentSize()
      if (w !== s.width || h !== s.height) win.setContentSize(s.width, s.height)
    }, { width, height })
    return d.window.evaluate(() => [window.innerWidth, window.innerHeight])
  }).toEqual([width, height])
  await d.window.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

// The errors since the last take, leaving none behind. With any, the end of the app's error output is printed for the log.
export function takeErrors(d: Daylens): string[] {
  const errors = d.errors.splice(0)
  if (errors.length) console.log(`The app's error output:\n${d.output.join('').slice(-4000)}`)
  return errors
}

// Each text is shown in `where`: innerText leaves out what CSS hides.
export async function shows(where: Locator, texts: string[]): Promise<void> {
  await expect(where).toBeVisible()
  for (const text of texts) await expect(where).toContainText(text, { useInnerText: true })
}

export async function screen(window: Page, name: 'Today' | 'Apps' | 'Chat' | 'Settings'): Promise<void> {
  // Chat's name also says how many agent sessions are waiting on the person.
  await window.getByRole('navigation').getByRole('button', { name: name === 'Chat' ? /^Chat/ : name }).click()
}

// Settings is a place of its own, or in the signed-in person's menu in a firm's Daylens.
export async function openSettings(window: Page): Promise<void> {
  const account = window.getByRole('navigation').getByRole('button', { name: /, account$/ })
  if (!(await account.count())) return screen(window, 'Settings')
  await account.click()
  await window.getByRole('menuitem', { name: 'Settings', exact: true }).click()
}

// On macOS Cmd+K belongs to the Edit menu's Search… item, which only the main process can press; elsewhere the window
// takes Ctrl+K itself.
export async function openSearch(d: Daylens): Promise<void> {
  if (process.platform === 'darwin')
    await d.app.evaluate(({ Menu }) => {
      const search = Menu.getApplicationMenu()?.items.find((i) => i.label === 'Edit')?.submenu?.items.find((i) => i.label === 'Search…')
      if (!search) throw new Error('no Search… item in the Edit menu')
      search.click({ triggeredByAccelerator: false })
    })
  else await d.window.keyboard.press('Control+K')
  await expect(d.window.getByRole('dialog', { name: 'Search' })).toBeVisible()
}
