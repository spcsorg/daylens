// The Agents screen on the pricing world's sessions: the stuck ones first, what each committed, and a pickup note another
// agent can resume from.
import { expect, test } from '@playwright/test'
import { close, launch, screen, sized, takeErrors } from './daylens.ts'

test('Agents lists today’s sessions by where they stand and copies a pickup note', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    // The screen's paint, from the click to the frame that shows its rows, and then its commits, five times over: the
    // budget is a visible response under 100 ms.
    const times: number[][] = []
    for (let i = 0; i < 5; i++) {
      await screen(d.window, 'Today')
      await screen(d.window, 'Chat')
      times.push(await d.window.evaluate(() => new Promise<number[]>((resolve) => {
        const start = performance.now()
        const at: Record<string, number> = {}
        addEventListener('daylens-mark', function on(e) {
          const name = (e as CustomEvent).detail as string
          if ((name !== 'agents_painted' && name !== 'agents_shipped') || name in at) return
          at[name] = -1
          requestAnimationFrame(() => {
            at[name] = performance.now() - start
            if (at.agents_painted! < 0 || !(at.agents_shipped! >= 0)) return
            removeEventListener('daylens-mark', on)
            resolve([at.agents_painted!, at.agents_shipped!])
          })
        })
        ;[...document.querySelectorAll<HTMLElement>('.topbar button')].find((b) => b.textContent === 'Agents')!.click()
      })))
    }
    console.log(`Agents on ${process.platform}, ms to rows painted: ${times.map((t) => Math.round(t[0]!)).join(', ')}; to commits shown: ${times.map((t) => Math.round(t[1]!)).join(', ')}`)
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
    // What each session committed on its branch while it ran, from its folder's history, newest first.
    await expect(main.getByRole('list', { name: 'Commits' })).toHaveCount(5)
    await expect(groups.nth(0).getByRole('listitem')).toHaveText(['Test rounding at each tier boundary3 PM, by an agent', 'Round usage meter totals to the cent2:20 PM, by an agent'])
    // The finished session's folder began before it did; that first commit isn't the session's.
    await expect(groups.nth(4).getByRole('listitem')).toHaveText(['Show annual prices on the pricing page11:35 AM'])
    await d.window.screenshot({ path: info.outputPath('agents.png'), animations: 'disabled' })

    // The note is the person's to paste: it says where the session stopped and how to resume it, in its own folder.
    await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.focus())
    await main.getByRole('button', { name: 'Copy pickup note for larkspur-web' }).first().click()
    await expect(main.getByRole('status').first()).toHaveText('Copied')
    // Windows keeps text on the clipboard with CRLF line ends.
    const note = (await d.app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll('\r\n', '\n')
    expect(note).toMatch(/^Claude Code session 0b6f2c1e-4a7d-4e59-9c3a-5d18e7f0a241 in .*larkspur-web, on branch usage-meter-rounding, started in the Claude app\.\nIt stopped at a usage limit at 2031-03-04 15:20\. The limit resets at 2031-03-04 18:40\.\nCommits made during the session:\n- Test rounding at each tier boundary \(2031-03-04 15:00\)\n- Round usage meter totals to the cent \(2031-03-04 14:20\)\nTo pick it up, run this in .*larkspur-web:\nclaude --resume 0b6f2c1e-4a7d-4e59-9c3a-5d18e7f0a241$/)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
