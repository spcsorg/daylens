import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { close, launch, sized, type Daylens } from './daylens.ts'
import { attach, fakeServices, member } from './work.ts'

const lio = { ...member, name: 'Lio Hart', email: 'lio@example.com', orgName: 'Lake & Linden' }
const modes = ['light', 'dark'] as const
async function both(d: Daylens, name: string) {
  for (const colorScheme of modes) {
    await d.window.emulateMedia({ colorScheme })
    await d.window.waitForTimeout(600)
    await attach(d, name + '-' + colorScheme)
  }
}
function screen(name: string) {
  const file = test.info().outputPath(name + '.png')
  try {
    if (process.platform === 'darwin') execFileSync('/usr/sbin/screencapture', ['-x', file])
    if (process.platform === 'win32') execFileSync('powershell.exe', ['-NoProfile', '-Command', "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('" + file + "')"])
  } catch (e) { console.log('no screen picture: ' + e) }
}

// GitHub's Mac screen is too short for a page 720 tall.
const sizes = [['880x560', { width: 880, height: 560 }], ['1120x720', { width: 1120, height: process.platform === 'darwin' ? 680 : 720 }]] as const
async function all(d: Daylens, name: string) {
  for (const [label, s] of sizes) { await sized(d, s); await both(d, name + '-' + label) }
  console.log(name + ' type ' + await d.window.evaluate(() => ['h1', 'p', '.btn'].map((q) => { const e = document.querySelector('.painted ' + q); const c = e && getComputedStyle(e); return c ? q + ' ' + c.font + ' ' + c.letterSpacing : q + ' none' }).join(' | ')))
}

test('sign-in and the welcome', async () => {
  const d = await launch({ world: 'empty', onboarded: false }, (w) => { w.env.DAYLENS_TEST_WORK_ACCOUNT = '1' })
  try {
    await fakeServices(d, false, lio)
    const page = d.window
    const next = page.getByRole('button', { name: 'Continue', exact: true })
    await expect(page.getByRole('textbox', { name: 'Work email' })).toBeVisible()
    await all(d, '1-sign-in')
    await page.getByRole('textbox', { name: 'Work email' }).fill(lio.email)
    await next.click()
    await page.locator('input[autocomplete="one-time-code"]').pressSequentially('424')
    await all(d, '2-code')
    await page.locator('input[autocomplete="one-time-code"]').fill('424242')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome, Lio')
    await all(d, '3-welcome')
    await sized(d, { width: 960, height: 620 })
    await d.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setPosition(20, 40); w.setAlwaysOnTop(true); w.focus() })
    for (const mode of modes) {
      await d.app.evaluate(({ nativeTheme }, m) => { nativeTheme.themeSource = m }, mode)
      await page.emulateMedia({ colorScheme: null })
      await page.waitForTimeout(800)
      screen('screen-' + mode)
    }
  } finally { await close(d) }
})

test('the window permission', async () => {
  test.skip(process.platform !== 'darwin')
  const d = await launch({ world: 'empty', onboarded: false })
  try {
    await d.app.evaluate(({ BrowserWindow, ipcMain }) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents
      const send = wc.send.bind(wc)
      wc.send = (channel: string, ...args: unknown[]) => channel === 'shell' ? send('shell', { platform: 'darwin', onboarded: false, helper: { running: true, accessibility: 'denied', titles: null } }) : send(channel, ...args)
      wc.send('shell')
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async (_e, a) => ({ ok: true, result: a?.a === 'open_settings_privacy' ? 'add' : null }))
    })
    await d.window.getByRole('button', { name: 'Start Daylens' }).click()
    await expect(d.window.getByRole('heading', { name: 'Let Daylens see your windows' })).toBeVisible()
    await all(d, '4-permission')
    await d.window.getByRole('button', { name: 'Open System Settings' }).click()
    await expect(d.window.getByRole('button', { name: 'Continue without' })).toBeVisible()
    await expect(d.window.locator('.chat-card-detail')).toBeVisible()
    await all(d, '5-permission-add')
  } finally { await close(d) }
})
