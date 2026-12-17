// Saving an Anthropic key in Settings: the key folds away, what it was for goes ahead, and a screen reader hears it.
import { test, expect } from '@playwright/test'
import { close, launch, sized, takeErrors } from './daylens.ts'

test('saving a key folds it, announces it and shows the saved key with Test and Remove', async () => {
  const d = await launch()
  try {
    await sized(d)
    // Anthropic accepts any key, and the key is kept in memory instead of the keychain (on Linux, as if a keyring ran).
    await d.app.evaluate(({ safeStorage }) => {
      safeStorage.isEncryptionAvailable = () => true
      safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
      safeStorage.encryptString = (s: string) => Buffer.from(s)
      safeStorage.decryptString = (b: Buffer) => b.toString()
      globalThis.fetch = async () => new Response(JSON.stringify({ data: [], has_more: false, first_id: null, last_id: null }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    await d.window.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click()
    await d.window.getByRole('tab', { name: 'AI', exact: true }).click()
    const main = d.window.getByRole('main')
    // A status region that is already on the page when its text arrives, so the text is announced.
    await d.window.evaluate(() => {
      const heard: string[] = []
      Object.assign(globalThis, { heard })
      new MutationObserver((changes) => {
        for (const c of changes) if (c.target instanceof HTMLElement && c.target.matches('[role="status"]') && c.target.textContent) heard.push(c.target.textContent)
      }).observe(document.querySelector('main')!, { subtree: true, childList: true })
    })
    await main.getByRole('button', { name: 'Add key', exact: true }).click()
    await main.getByRole('textbox', { name: 'Anthropic API key' }).fill('sk-ant-api03-' + 'Example0Key1For2The3Test4Only'.repeat(2))
    await main.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(main.getByRole('button', { name: 'Test', exact: true })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Remove', exact: true })).toBeVisible()
    await expect(main.getByText('Saved key', { exact: true })).toHaveCount(1)
    expect(await d.window.evaluate(() => (globalThis as unknown as { heard: string[] }).heard)).toContain('Key saved')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
