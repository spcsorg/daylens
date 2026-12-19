// The Agents screen on the pricing world's sessions: the stuck ones first, and a pickup note another agent can resume from.
import { expect, test } from '@playwright/test'
import { close, launch, screen, sized, takeErrors } from './daylens.ts'

test('Agents lists today’s sessions by where they stand and copies a pickup note', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    // The screen's paint, from the click to the frame that shows it, five times over: the budget is a visible response
    // under 100 ms.
    const paints: number[] = []
    for (let i = 0; i < 5; i++) {
      await screen(d.window, 'Today')
      paints.push(await d.window.evaluate(() => new Promise<number>((resolve) => {
        const start = performance.now()
        addEventListener('daylens-mark', function on(e) {
          if ((e as CustomEvent).detail !== 'agents_painted') return
          removeEventListener('daylens-mark', on)
          requestAnimationFrame(() => resolve(performance.now() - start))
        })
        ;[...document.querySelectorAll<HTMLElement>('nav button')].find((b) => b.textContent === 'Agents')!.click()
      })))
    }
    console.log(`Agents paint on ${process.platform}, ms: ${paints.map(Math.round).join(', ')}`)
    const main = d.window.getByRole('main')
    await expect(main.getByRole('heading', { level: 1 })).toHaveText('Agents')
    const groups = main.getByRole('region')
    await expect(groups).toHaveText([
      /^Stopped at a usage limit.*larkspur-webusage-meter-rounding.*Claude Code in the Claude app · Limit resets at 6:40 PM/,
      /^Stalled.*checkout-tests.*Codex in a terminal · Nothing since 4:45 PM/,
      /^Waiting on you.*pricing-tiers-copy.*Claude Code in a terminal · Waiting since 5:22 PM/,
      /^Working.*larkspur-docsannual-discount.*Claude Code in the Claude app · Last active at 5:29 PM/,
      /^Finished.*Codex in the Codex app · Finished at 11:50 AM/,
    ])
    await d.window.screenshot({ path: info.outputPath('agents.png'), animations: 'disabled' })

    // The note is the person's to paste: it says where the session stopped and how to resume it, in its own folder.
    await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.focus())
    await main.getByRole('button', { name: 'Copy pickup note for larkspur-web' }).first().click()
    await expect(main.getByRole('status').first()).toHaveText('Copied')
    // Windows keeps text on the clipboard with CRLF line ends.
    const note = (await d.app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll('\r\n', '\n')
    expect(note).toMatch(/^Claude Code session 0b6f2c1e-4a7d-4e59-9c3a-5d18e7f0a241 in .*larkspur-web, on branch usage-meter-rounding, started in the Claude app\.\nIt stopped at a usage limit at 2031-03-04 15:20\. The limit resets at 2031-03-04 18:40\.\nTo pick it up, run this in .*larkspur-web:\nclaude --resume 0b6f2c1e-4a7d-4e59-9c3a-5d18e7f0a241$/)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
