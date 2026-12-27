// Enterprise first run: the three welcome steps, Back and Continue, what the firm sees, then Start Daylens to Today. Runs only on a
// build made with VITE_DAYLENS_ENTERPRISE=1; the standard build keeps the personal onboarding.
import { test, expect, type Locator } from '@playwright/test'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch, sized, takeErrors, welcomeSignIn, type Daylens } from './daylens.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1', 'enterprise build only')

const STEPS = [
  ['Your calendar fills itself in', 'Meetings, documents and email become your day, grouped by client.'],
  ['Calls are picked up for you', 'Teams calls land in your day on their own.'],
  ['Change anything by asking', 'Type a sentence to fix an entry.'],
] as const

async function onStep(main: Locator, i: number): Promise<void> {
  const [title, lead] = STEPS[i]!
  await expect(main.getByRole('heading', { level: 1 })).toHaveText(title)
  await expect(main.getByText(lead, { exact: true })).toBeVisible()
  await expect(main.getByRole('img', { name: `Step ${i + 1} of 4` })).toBeVisible()
  await expect(main.getByRole('button', { name: 'Back', exact: true })).toHaveCount(i === 0 ? 0 : 1)
  await expect(main.locator('canvas.wl-sky')).toHaveAttribute('data-phase', String(i + 1))
}

async function onFirmPage(main: Locator): Promise<Locator> {
  await expect(main.getByRole('heading', { level: 1 })).toHaveText('What your firm sees')
  await expect(main.getByRole('img', { name: 'Step 4 of 4' })).toBeVisible()
  await expect(main.getByRole('listitem')).toHaveCount(7)
  await expect(main.getByText('Your firm never sees', { exact: true })).toBeVisible()
  const start = main.getByRole('button', { name: 'Start Daylens', exact: true })
  await expect(start).toBeInViewport({ ratio: 1 })
  return start
}

const onboarded = (d: Daylens) => (JSON.parse(readFileSync(path.join(d.world.shell, 'shell.json'), 'utf8')) as { onboarded: boolean }).onboarded

async function cpu(d: Daylens) {
  return d.app.evaluate(({ app }) => {
    const usage = app.getAppMetrics()
    const percent = (type?: string) => usage.filter((p) => !type || p.type === type).reduce((sum, p) => sum + p.cpu.percentCPUUsage, 0)
    return { total: percent(), renderer: percent('Tab'), gpuProcess: percent('GPU') }
  })
}

// Windows reports one counter per engine. Keep the busiest for Electron's GPU process, including a real zero.
async function windowsGpu(d: Daylens) {
  const pid = await d.app.evaluate(({ app }) => app.getAppMetrics().find((p) => p.type === 'GPU')?.pid)
  if (!pid) return 'unavailable'
  const counter = String.raw`
    $samples = (Get-Counter '\GPU Engine(*)\Utilization Percentage' -ErrorAction Stop).CounterSamples |
      Where-Object { $_.InstanceName -like 'pid_${pid}_*' -and $_.Status -eq 0 }
    if ($samples) { ($samples | Measure-Object CookedValue -Maximum).Maximum.ToString([cultureinfo]::InvariantCulture) }
  `
  const sample = () => new Promise<number | 'unavailable'>((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', counter], { timeout: 6000, windowsHide: true }, (error, out) => {
      resolve(!error && out.trim() && Number.isFinite(Number(out)) ? Number(out) : 'unavailable')
    })
  })
  const idle = await sample()
  if (idle === 'unavailable') return idle
  const main = d.window.getByRole('main')
  await main.getByRole('button', { name: 'Back', exact: true }).click()
  const moving = sample()
  await onStep(main, 1)
  await main.getByRole('button', { name: 'Continue', exact: true }).click()
  return { moving: await moving, idle }
}

for (const motion of ['no-preference', 'reduce'] as const) {
  test(`enterprise sign-in: wrong code, automatic verification and a settled sky (motion: ${motion})`, async ({}, info) => {
    test.skip(!!process.env.DAYLENS_E2E_APP, 'Sign-in fixtures are only injected from source')
    const d = await launch({ world: 'empty', onboarded: false })
    try {
      await sized(d)
      await d.window.emulateMedia({ reducedMotion: motion })
      await welcomeSignIn(d)
      const main = d.window.getByRole('main')
      const sky = main.locator('canvas.wl-sky')
      const next = main.getByRole('button', { name: 'Continue', exact: true })
      await expect(sky).toHaveAttribute('data-phase', '0')
      await expect(sky).toHaveAttribute('data-renderer', /^(webgl|fallback)$/)
      await expect(main.locator('.wl-card')).toHaveCount(0)
      await main.getByRole('textbox', { name: 'Work email' }).fill('staff@example.com')
      await next.click()
      const code = main.locator('input[autocomplete="one-time-code"]')
      await expect(code).toBeFocused()
      await expect(main.getByText(/^Resend in \d:\d\d$/)).toBeVisible()
      await expect(main.getByRole('button', { name: /Resend code/ })).toHaveCount(0)
      await d.window.evaluate(() => {
        const cleared: number[] = []
        Object.assign(window, { cleared })
        document.addEventListener('animationstart', (e) => {
          if (e.animationName === 'wl-bounce') performance.mark('bounce')
          if (e.animationName === 'wl-code-clear') cleared.push([...document.querySelectorAll('.wl-code span')].indexOf(e.target as Element))
        })
      })
      await code.fill('111111')
      await expect(main.getByRole('alert')).toContainText('That code didn’t work.')
      await expect(code).toHaveAttribute('aria-invalid', 'true')
      await expect(sky).toHaveAttribute('data-phase', '0')
      await expect.poll(() => d.window.evaluate(() => performance.getEntriesByName('bounce').length)).toBe(motion === 'reduce' ? 0 : 1)
      await d.window.screenshot({ path: info.outputPath('enterprise-welcome-wrong-code.png'), animations: 'disabled' })
      // The wrong code clears from the right, box by box, or all at once with reduced motion; the message stays.
      await expect(code).toHaveValue('')
      const cleared = await d.window.evaluate(() => (window as Window & { cleared?: number[] }).cleared)
      expect(motion === 'reduce' ? cleared?.toSorted() : cleared).toEqual(motion === 'reduce' ? [0, 1, 2, 3, 4, 5] : [5, 4, 3, 2, 1, 0])
      await expect(main.getByRole('alert')).toContainText('That code didn’t work.')
      await expect(main.locator('.wl-code span:not(:empty)')).toHaveCount(0)
      await d.window.evaluate(() => {
        // Sample display frames independently of the app's own animation requests, including on the CSS fallback.
        const request = window.requestAnimationFrame.bind(window)
        window.requestAnimationFrame = (callback) => request((time) => {
          performance.mark('app-frame')
          callback(time)
        })
        const sample = (time: number) => {
          performance.mark('display-frame', { startTime: time })
          if (!document.querySelector('canvas.wl-sky[data-phase="3"]') || document.getAnimations().length) request(sample)
        }
        request(sample)
      })
      await cpu(d) // Electron measures from the preceding getAppMetrics call.
      await code.fill('424242')
      for (let i = 0; i < STEPS.length; i++) {
        if (i) await next.click()
        await onStep(main, i)
        await expect(main.locator('.wl-people > span')).toHaveCount(i === 2 ? 1 : 0)
        await expect(main.locator('.wl-ask')).toHaveCount(i === 2 ? 1 : 0)
        const stage = main.locator('.wl-stage')
        if (motion === 'reduce') expect(await stage.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
        await expect.poll(() => stage.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
      }
      await expect.poll(() => d.window.evaluate(() => document.getAnimations().length)).toBe(0)
      const moving = await cpu(d)
      const frames = await d.window.evaluate(() => {
        const times = performance.getEntriesByName('display-frame').map((m) => m.startTime)
        const gaps = times.slice(1).map((t, i) => t - times[i]!).sort((a, b) => a - b)
        return { samples: gaps.length, p50: gaps[Math.floor(gaps.length / 2)], p95: gaps[Math.floor(gaps.length * 0.95)], max: gaps.at(-1), appFrames: performance.getEntriesByName('app-frame').length }
      })
      if (motion === 'reduce') expect(frames.appFrames).toBe(0)
      // An idle CPU sample needs a full interval without the frame sampler itself running.
      await d.window.waitForTimeout(1000)
      const idle = await cpu(d)
      expect(await d.window.evaluate(() => performance.getEntriesByName('app-frame').length)).toBe(frames.appFrames)
      const gpu = await d.app.evaluate(async ({ app }) => {
        const info = await app.getGPUInfo('complete') as { auxAttributes?: { glRenderer?: string } }
        return { glRenderer: info.auxAttributes?.glRenderer ?? 'unknown', webgl: app.getGPUFeatureStatus().webgl }
      })
      console.log('Enterprise welcome', JSON.stringify({ platform: process.platform, motion, sky: await sky.getAttribute('data-renderer'), gpu, frameMs: frames, cpuPercent: { moving, idle } }))
      if (process.platform === 'win32' && motion === 'no-preference') console.log('Busiest GPU engine (%)', await windowsGpu(d))
      expect(onboarded(d)).toBe(false)
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })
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
  await d.window.evaluate(() => {
    const cleared: number[] = []
    Object.assign(globalThis, { cleared })
    document.addEventListener('animationstart', (e) => {
      if (e.animationName === 'wl-code-clear') cleared.push([...document.querySelectorAll('.wl-code span')].indexOf(e.target as Element))
    })
  })
  const cleared = () => d.window.evaluate(() => (globalThis as unknown as { cleared: number[] }).cleared)
  return { main, code, cleared }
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
    await onStep(main, 0)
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
    const next = main.getByRole('button', { name: 'Continue', exact: true })
    await next.click()
    await next.click()
    await next.click()
    const start = await onFirmPage(main)
    await start.click()
    // Only macOS has a permission to ask for; elsewhere a slow answer holds nobody up.
    if (process.platform === 'darwin') {
      await expect(main.getByRole('heading', { name: 'Let Daylens see your windows' })).toBeVisible()
      await gate.evaluate((g, permission) => g.release(permission), permission)
    }
    if (retry) {
      await expect(d.window.getByRole('status')).toHaveText('That didn’t work. Try again.')
      await expect(main.getByRole('button', { name: 'Open System Settings' })).toHaveCount(0)
      await main.getByRole('button', { name: 'Start Daylens', exact: true }).or(next).click()
    }
    await expect(d.window.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(await gate.evaluate(g => g.attempts())).toBe(retry ? 2 : 1)
    if (!retry) {
      await expect(main.getByRole('region', { name: 'Timeline' })).toBeVisible()
      await d.window.screenshot({ path: info.outputPath('enterprise-welcome-today.png'), animations: 'disabled' })
    }
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('enterprise welcome: three steps with Back, what the firm sees, then Today, remembered on disk', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    const main = d.window.getByRole('main')
    const next = main.getByRole('button', { name: 'Continue', exact: true })
    await onStep(main, 0)
    await expect(main).not.toContainText('Let Daylens see your windows')
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-1.png'), animations: 'disabled' })
    await next.click()
    await onStep(main, 1)
    await main.getByRole('button', { name: 'Back', exact: true }).click()
    await onStep(main, 0)
    await next.click()
    await onStep(main, 1)
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-2.png'), animations: 'disabled' })
    await next.click()
    await onStep(main, 2)
    const cards = main.locator('.wl-stage .wl-card')
    await expect(cards).toHaveCount(2)
    for (const card of await cards.all()) await expect(card).toBeInViewport({ ratio: 1 })
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-3.png'), animations: 'disabled' })
    await next.click()
    const start = await onFirmPage(main)
    await expect(main.locator('.wl-stage .wl-card')).toHaveCount(1)
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-4.png'), animations: 'disabled' })
    await sized(d, { width: 880, height: 560 })
    await onFirmPage(main)
    await expect(main.getByRole('heading', { level: 1 })).toBeInViewport({ ratio: 1 })
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-4-small.png'), animations: 'disabled' })
    expect(onboarded(d)).toBe(false)
    await start.click()
    await expect(d.window.getByRole('navigation').getByRole('button', { name: 'Today', exact: true })).toHaveAttribute('aria-current', 'page')
    expect(onboarded(d)).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

// The sky keeps its daylight colours in Dark, so the frosted cards on it stay near-white and need the light theme's ink.
test('enterprise welcome: in Dark the cards on the sky keep dark, readable text', async ({}, info) => {
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await sized(d)
    await d.window.emulateMedia({ colorScheme: 'dark' })
    const main = d.window.getByRole('main')
    const next = main.getByRole('button', { name: 'Continue', exact: true })
    for (let i = 0; i < 3; i++) {
      if (i) await next.click()
      await onStep(main, i)
      await expect(main.locator('.wl-stage .wl-card').first()).toBeVisible()
      // Contrast against white: the cards are at least 68% white over a bright sky. An avatar's tinted initial repeats
      // the name beside it, as in Light.
      const weak = await main.locator('.wl-stage .wl-card').evaluateAll((cards) => {
        const channel = (c: number) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        const contrast = (color: string) => {
          const [r, g, b] = color.match(/[\d.]+/g)!.map(Number) as [number, number, number]
          return 1.05 / (0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b) + 0.05)
        }
        return cards.flatMap((card) => [...card.querySelectorAll<HTMLElement>('*')])
          .filter((el) => !el.matches('.pv-chip b') && [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()))
          .map((el) => ({ text: el.textContent!.trim(), ratio: contrast(getComputedStyle(el).color) }))
          .filter(({ ratio }) => ratio < 4.5)
      })
      expect(weak).toEqual([])
    }
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-3-dark.png'), animations: 'disabled' })
    await next.click()
    await onFirmPage(main)
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-4-dark.png'), animations: 'disabled' })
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
    await onStep(main, 0)
    await d.app.evaluate(({ BrowserWindow, ipcMain }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      const windows = { helper: { running: true, accessibility: 'not_applicable', titles: null } }
      wc.send = (channel: string, ...args: unknown[]) => send(channel, ...(channel === 'shell' ? [{ ...(args[0] as object), ...windows }] : args))
      wc.send('shell', { login_item: false, appearance: 'system', onboarded: false, bench: false })
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async () => ({ ok: false, error: 'save_failed' }))
    })
    const next = main.getByRole('button', { name: 'Continue', exact: true })
    await next.click()
    await next.click()
    await onStep(main, 2)
    await next.click()
    const start = await onFirmPage(main)
    await start.click()
    await expect(d.window.getByText('That didn’t work. Try again.', { exact: true })).toBeVisible()
    await onFirmPage(main)
    await expect(start).toBeEnabled()
    await d.window.screenshot({ path: info.outputPath('enterprise-welcome-save-error.png'), animations: 'disabled' })
    expect(onboarded(d)).toBe(false)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
