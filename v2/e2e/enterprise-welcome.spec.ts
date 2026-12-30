// Enterprise first run: sign-in, the welcome, then Start Daylens to Today, all beside the lake. Runs only on a build made with
// VITE_DAYLENS_ENTERPRISE=1; the standard build keeps the personal onboarding.
import { test, expect, type Locator } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch, sized, takeErrors, welcomeSignIn, type Daylens } from './daylens.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1', 'enterprise build only')

const ROWS = ['Work as usual', 'Review your week', 'Send for approval']

/** The one page after sign-in. This build has nobody signed in, so it greets no one by name. */
async function onWelcome(main: Locator): Promise<Locator> {
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('Welcome')
  await expect(main.getByText('Daylens puts client work in your timesheet.', { exact: true })).toBeVisible()
  await expect(main.getByRole('listitem').locator('strong')).toHaveText(ROWS)
  await expect(main.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
  const start = main.getByRole('button', { name: 'Start Daylens', exact: true })
  await expect(start).toBeInViewport({ ratio: 1 })
  return start
}

const onboarded = (d: Daylens) => (JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8')) as { onboarded: boolean }).onboarded

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`enterprise sign-in: wrong code, automatic verification and a settled lake (motion: ${motion})`, async ({}, info) => {
    test.skip(!!process.env.DAYLENS_E2E_APP, 'Sign-in fixtures are only injected from source')
    const d = await launch({ world: 'empty', onboarded: false })
    try {
      await sized(d)
      await d.window.emulateMedia({ reducedMotion: motion })
      await welcomeSignIn(d)
      const main = d.window.getByRole('main')
      const next = main.getByRole('button', { name: 'Continue', exact: true })
      const sun = main.getByRole('slider', { name: 'Sun, morning to evening' })
      await expect(sun).toHaveAttribute('aria-valuetext', 'Morning')
      await sun.press('End')
      await expect(sun).toHaveAttribute('aria-valuetext', 'Evening')
      await main.getByRole('textbox', { name: 'Work email' }).fill('staff@example.com')
      await next.click()
      const code = main.locator('input[autocomplete="one-time-code"]')
      await expect(code).toBeFocused()
      await expect(main.getByText(/^Resend in \d:\d\d$/)).toBeVisible()
      await expect(main.getByRole('button', { name: /Resend code/ })).toHaveCount(0)
      await d.window.evaluate(() => {
        document.addEventListener('animationstart', (e) => {
          if (e.animationName === 'wl-bounce') performance.mark('bounce')
        })
      })
      const boxes = await watchClears(d)
      await code.fill('111111')
      await expect(main.getByRole('alert')).toContainText('That code didn’t work.')
      await expect(code).toHaveAttribute('aria-invalid', 'true')
      await expect.poll(() => d.window.evaluate(() => performance.getEntriesByName('bounce').length)).toBe(motion === 'reduce' ? 0 : 1)
      // Finishing animations for this screenshot would also finish the clear we are timing.
      await d.window.screenshot({ path: info.outputPath('enterprise-welcome-wrong-code.png') })
      // The wrong code clears from the right, box by box, or all at once with reduced motion; the message stays.
      await expect(code).toHaveValue('')
      const cleared = await boxes()
      expect(motion === 'reduce' ? cleared.toSorted() : cleared).toEqual(motion === 'reduce' ? [0, 1, 2, 3, 4, 5] : [5, 4, 3, 2, 1, 0])
      await expect(main.getByRole('alert')).toContainText('That code didn’t work.')
      await expect(main.locator('.wl-code span:not(:empty)')).toHaveCount(0)
      await code.fill('424242')
      await onWelcome(main)
      // The same lake, with the sun where it was left, and nothing drawn once it has settled.
      await expect(sun).toHaveAttribute('aria-valuetext', 'Evening')
      await expect.poll(() => d.window.evaluate(() => document.getAnimations().length)).toBe(0)
      await d.window.waitForTimeout(500)
      const frames = await d.window.evaluate(async () => {
        const request = window.requestAnimationFrame.bind(window)
        let n = 0
        window.requestAnimationFrame = (callback) => (n++, request(callback))
        await new Promise((resolve) => setTimeout(resolve, 1000))
        window.requestAnimationFrame = request
        return n
      })
      expect(frames).toBe(0)
      expect(onboarded(d)).toBe(false)
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })
}

/** The boxes the wrong-code clear has started on, in the order they were set to start. A slow computer starts two in one frame,
 * and the browser then reports them from the left. */
async function watchClears(d: Daylens) {
  await d.window.evaluate(() => {
    const clears: { box: number; at: number }[] = []
    Object.assign(window, { clears })
    document.addEventListener('animationstart', (e) => {
      if (e.animationName !== 'wl-code-clear') return
      const box = e.target as Element
      const run = box.getAnimations().find((a) => (a as CSSAnimation).animationName === 'wl-code-clear')!
      clears.push({ box: [...document.querySelectorAll('.wl-code span')].indexOf(box), at: Number(run.startTime) + Number(run.effect!.getTiming().delay) })
    })
  })
  return () => d.window.evaluate(() => (window as unknown as { clears: { box: number; at: number }[] }).clears.toSorted((a, b) => a.at - b.at).map((c) => c.box))
}

// Opens the code step and records each box the wrong-code clear starts on, in order.
async function codeStep(d: Daylens) {
  await sized(d)
  await welcomeSignIn(d)
  const main = d.window.getByRole('main')
  await main.getByRole('textbox', { name: 'Work email' }).fill('staff@example.com')
  await main.getByRole('button', { name: 'Continue', exact: true }).click()
  const code = main.locator('input[autocomplete="one-time-code"]')
  await expect(code).toBeFocused()
  return { main, code, cleared: await watchClears(d) }
}

test('enterprise sign-in: Enter during a wrong code\'s hold checks it again, and the code clears once', async () => {
  test.skip(!!process.env.DAYLENS_E2E_APP, 'Sign-in fixtures are only injected from source')
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    const { main, code, cleared } = await codeStep(d)
    await code.fill('111111')
    await expect(main.getByRole('alert')).toContainText('That code didn’t work.')
    await d.window.waitForTimeout(500)
    await code.press('Enter')
    await expect(code).toHaveValue('')
    expect(await cleared()).toEqual([5, 4, 3, 2, 1, 0])
    await d.window.waitForTimeout(1000)
    expect(await cleared()).toHaveLength(6)
    await expect(main.locator('.wl-code span:not(:empty)')).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('enterprise sign-in: typing during a wrong code\'s hold keeps what you type, and the digit rises in', async () => {
  test.skip(!!process.env.DAYLENS_E2E_APP, 'Sign-in fixtures are only injected from source')
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    const { main, code, cleared } = await codeStep(d)
    await code.fill('222222')
    await expect(main.getByRole('alert')).toContainText('That code didn’t work.')
    // The digit is new to its box even when it is the one that was there.
    const first = await main.locator('.wl-code span > i').first().elementHandle()
    await code.press('2')
    await expect(main.locator('.wl-code span:not(:empty)')).toHaveCount(1)
    expect(await first!.evaluate((i) => i.isConnected)).toBe(false)
    await d.window.waitForTimeout(1500)
    await expect(code).toHaveValue('2')
    expect(await cleared()).toEqual([])
    await expect(main.locator('.wl-code span:not(:empty)')).toHaveCount(1)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

for (const [permission, title] of [
  ['granted', 'a late permission grant opens Today by itself'],
  ['not_applicable', 'a late Windows permission result still lets Continue retry a failed automatic save'],
] as const) test(title, async ({}, info) => {
  const retry = permission === 'not_applicable'
  const d = await launch({ world: retry ? 'empty' : 'pricing', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    const start = await onWelcome(main)
    const gate = await d.app.evaluateHandle(({ BrowserWindow, ipcMain }, retry) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      let attempts = 0
      let accessibility: string | null = null
      wc.send = (channel, ...args) => {
        if (channel !== 'shell') return send(channel, ...args)
        send('shell', { onboarded: false, helper: { running: true, accessibility, titles: null } })
      }
      wc.send('shell')
      ipcMain.removeHandler('action')
      ipcMain.handle('action', (_, action) => ({ ok: action.a === 'onboarded' && ++attempts === (retry ? 2 : 1), error: 'save_failed' }))
      return {
        attempts: () => attempts,
        release(value: string) {
          accessibility = value
          wc.send('shell')
        },
      }
    }, retry)
    await start.click()
    // Only macOS has a permission to ask for; elsewhere a slow answer holds nobody up.
    if (process.platform === 'darwin') {
      await expect(main.getByRole('heading', { name: 'Let Daylens see your windows' })).toBeVisible()
      await gate.evaluate((g, permission) => g.release(permission), permission)
    }
    if (retry) {
      await expect(d.window.getByRole('status')).toHaveText('That didn’t work. Try again.')
      await expect(main.getByRole('button', { name: 'Open System Settings' })).toHaveCount(0)
      await main.getByRole('button', { name: 'Start Daylens', exact: true }).or(main.getByRole('button', { name: 'Continue', exact: true })).click()
    }
    await expect(d.window.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(await gate.evaluate(g => g.attempts())).toBe(retry ? 2 : 1)
    if (!retry) {
      await expect(main.locator('.session').first()).toBeVisible()
      await d.window.screenshot({ path: info.outputPath('enterprise-welcome-today.png'), animations: 'disabled' })
    }
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a permission that arrives as System Settings opens waits for Continue', async () => {
  const d = await launch({ world: 'pricing', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    const start = await onWelcome(main)
    const gate = await d.app.evaluateHandle(({ BrowserWindow, ipcMain }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      const opens = Promise.withResolvers<void>()
      let accessibility = 'denied'
      const asked: string[] = []
      wc.send = (channel, ...args) => {
        if (channel !== 'shell') return send(channel, ...args)
        send('shell', { onboarded: false, helper: { running: true, accessibility, titles: null } })
      }
      wc.send('shell')
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async (_, { a }) => {
        asked.push(a)
        if (a === 'open_settings_privacy') await opens.promise
        return { ok: true, result: null }
      })
      return {
        asked: () => asked,
        open: () => opens.resolve(),
        allow() {
          accessibility = 'granted'
          wc.send('shell')
        },
      }
    })
    const asked = () => gate.evaluate((g) => g.asked())
    await start.click()
    await main.getByRole('button', { name: 'Open System Settings' }).click()
    await expect.poll(asked).toContain('open_settings_privacy')
    await gate.evaluate((g) => g.allow())
    const next = main.getByRole('button', { name: 'Continue', exact: true })
    await expect(next).toBeVisible()
    await gate.evaluate((g) => g.open())
    await expect(next).toBeEnabled()
    expect(await asked()).not.toContain('onboarded')
    await next.click()
    await expect(d.window.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('enterprise welcome: one page beside the lake, then Today, remembered on disk', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    for (const colorScheme of ['light', 'dark'] as const) {
      await d.window.emulateMedia({ colorScheme })
      await onWelcome(main)
      // The painting explains nothing, and the page doesn't say what the firm sees: Settings › Account has that whole.
      await expect(main).not.toContainText(/drag|sees|Let Daylens see your windows/i)
      // Every word reads against what is behind it.
      const weak = () => main.locator('.paper-pane').evaluate((pane) => {
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
        const rgba = (color: string) => {
          ctx.clearRect(0, 0, 1, 1)
          ctx.fillStyle = color
          ctx.fillRect(0, 0, 1, 1)
          return [...ctx.getImageData(0, 0, 1, 1).data] as [number, number, number, number]
        }
        const light = (color: string) => {
          const [r, g, b] = rgba(color).map((c) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4) as [number, number, number, number]
          return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        const behind = (el: Element | null): string => !el ? 'white' : rgba(getComputedStyle(el).backgroundColor)[3] === 255 ? getComputedStyle(el).backgroundColor : behind(el.parentElement)
        return [...pane.querySelectorAll('*')]
          .filter((el) => [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()))
          .map((el) => {
            const [a, b] = [light(getComputedStyle(el).color), light(behind(el))].sort((x, y) => y - x) as [number, number]
            return { text: el.textContent!.trim(), ratio: (a + 0.05) / (b + 0.05) }
          })
          .filter(({ ratio }) => ratio < 4.5)
      })
      // The button's colour takes a moment to follow the theme.
      await expect.poll(weak).toEqual([])
      await d.window.screenshot({ path: info.outputPath(`enterprise-welcome-${colorScheme}.png`), animations: 'disabled' })
    }
    await sized(d, { width: 880, height: 560 })
    const start = await onWelcome(main)
    await expect(main.getByRole('heading', { level: 1 })).toBeInViewport({ ratio: 1 })
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-small.png'), animations: 'disabled' })
    expect(onboarded(d)).toBe(false)
    await start.click()
    await expect(d.window.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(onboarded(d)).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

// Where there is no permission to ask for (Windows), Start Daylens finishes; a failed save says so and stays put.
test('enterprise welcome: a failed finish keeps the last step open and shows an error', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    const start = await onWelcome(main)
    await d.app.evaluate(({ BrowserWindow, ipcMain }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      const windows = { helper: { running: true, accessibility: 'not_applicable', titles: null } }
      wc.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'shell' ? [{ ...(args[0] as object), ...windows }] : args))
      wc.send('shell', { login_item: false, appearance: 'system', onboarded: false, bench: false })
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async () => ({ ok: false, error: 'save_failed' }))
    })
    await start.click()
    await expect(d.window.getByText('That didn’t work. Try again.', { exact: true })).toBeVisible()
    await onWelcome(main)
    await expect(start).toBeEnabled()
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-save-error.png'), animations: 'disabled' })
    expect(onboarded(d)).toBe(false)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a slow laptop still finishes moving the sun in half a second', async () => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    await d.window.emulateMedia({ reducedMotion: 'no-preference' })
    const sun = d.window.getByRole('slider', { name: 'Sun, morning to evening' })
    await expect(sun).toHaveAttribute('aria-valuetext', 'Morning')
    const result = await sun.evaluate(async (element) => {
      const request = window.requestAnimationFrame
      await new Promise<void>((resolve) => request(() => request(() => resolve())))
      const frames: FrameRequestCallback[] = []
      window.requestAnimationFrame = (callback) => frames.push(callback)
      try {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
        const now = performance.now()
        for (let ms = 0; ms <= 500; ms += 100) for (const frame of frames.splice(0)) frame(now + ms)
        return { value: element.getAttribute('aria-valuenow'), pending: frames.length }
      } finally {
        window.requestAnimationFrame = request
      }
    })
    expect(result).toEqual({ value: '100', pending: 0 })
  } finally {
    await close(d)
  }
})
