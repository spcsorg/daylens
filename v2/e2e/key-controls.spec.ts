import { test, expect } from '@playwright/test'
import { close, launch, screen, sized, takeErrors } from './daylens.ts'

test.skip(process.platform === 'win32', 'source stand-in helper does not launch on Windows; packaged checks run separately')

test('key controls recover from rejected actions, retain replacement state, and show removal failures', async ({}, info) => {
  const d = await launch({ world: 'pricing', paused: true })
  try {
    await sized(d)
    await d.app.evaluate(({ ipcMain }) => {
      let saved = false
      const counts: Record<string, number> = {}
      ipcMain.removeHandler('action')
      ipcMain.handle('action', async (_event, a) => {
        const n = counts[a.a] = (counts[a.a] ?? 0) + 1
        if (a.a === 'ai_status') return { ok: true, result: { saved } }
        if (a.a === 'ai_key_save') {
          if (n === 1) throw new Error('invented transport failure')
          if (a.key === 'sk-invented-empty') return { ok: false, error: 'Your Anthropic account is out of credit. Add credit in the Anthropic Console, then try again.' }
          saved = true
          return { ok: true }
        }
        if (a.a === 'ai_key_test') {
          if (n === 1) throw new Error('invented transport failure')
          return { ok: true }
        }
        if (a.a === 'ai_key_clear') {
          if (n === 1) return { ok: false, error: 'The key couldn’t be removed. Try again.' }
          if (n === 2) throw new Error('invented transport failure')
          saved = false
          return { ok: true }
        }
        return { ok: true }
      })
    })
    await screen(d.window, 'Settings')
    const paint = await d.window.evaluate(() => new Promise<number>(resolve => {
      const start = performance.now()
      const observer = new MutationObserver(() => {
        if (document.querySelector('.key-form')) { observer.disconnect(); resolve(performance.now() - start) }
      })
      observer.observe(document.body, { childList: true, subtree: true })
      ;[...document.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(b => b.textContent === 'AI')!.click()
    }))
    console.log(JSON.stringify({ ai_tab_visible_ms: paint }))
    await d.window.screenshot({ path: info.outputPath('key-form.png'), animations: 'disabled' })
    await info.attach('AI tab visible response', { body: JSON.stringify({ milliseconds: paint }), contentType: 'application/json' })
    await expect(d.window.getByText('Saving or testing sends a tiny paid request to Anthropic. No activity is sent.')).toBeVisible()
    const key = d.window.getByLabel('Anthropic API key')
    await key.fill('sk-invented-good')
    await d.window.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(d.window.getByRole('alert')).toHaveText('The key couldn’t be saved. Try again.')
    await expect(d.window.getByRole('button', { name: 'Save', exact: true })).toBeEnabled()
    await d.window.getByRole('button', { name: 'Save', exact: true }).click()
    await d.window.getByRole('button', { name: 'Replace', exact: true }).click()
    await key.fill('sk-invented-empty')
    await d.window.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(d.window.getByRole('alert')).toContainText('out of credit')
    await expect(d.window.getByText('Your saved key stays in place until the replacement works.')).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('replacement-no-credit.png'), animations: 'disabled' })
    await key.fill('sk-invented-replacement')
    await d.window.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(key).toHaveCount(0)
    await expect(d.window.getByRole('status')).toHaveText('Replacement saved.')
    await d.window.getByRole('button', { name: 'Test', exact: true }).click()
    await expect(d.window.getByRole('status')).toHaveText('The key couldn’t be tested. Try again.')
    await d.window.getByRole('button', { name: 'Test', exact: true }).click()
    await expect(d.window.getByRole('status')).toHaveText('The key works with Claude.')
    for (let n = 0; n < 2; n++) {
      await d.window.getByRole('button', { name: 'Remove', exact: true }).click()
      await expect(d.window.getByRole('status')).toHaveText('The key couldn’t be removed. Try again.')
      await expect(d.window.getByRole('button', { name: 'Remove', exact: true })).toBeEnabled()
    }
    await d.window.screenshot({ path: info.outputPath('remove-failure.png'), animations: 'disabled' })
    await d.window.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(key).toBeVisible()
    expect(takeErrors(d)).toEqual([])
  } finally { await close(d) }
})
