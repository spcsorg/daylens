// Daylens Enterprise: Ask Daylens opens as a panel beside Today (Figma 07), Today stays where it was, and a follow-up
// carries the whole conversation before it. Runs only on a build made with VITE_DAYLENS_ENTERPRISE=1.
import { test, expect } from '@playwright/test'
import type { DayView } from '../app/shared/types.ts'
import { close, launch, shows, sized, takeErrors } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1', 'Daylens Enterprise only: build and run with VITE_DAYLENS_ENTERPRISE=1')

const [today, yesterday] = fixtures.ask as [(typeof fixtures.ask)[number], (typeof fixtures.ask)[number]]
const FIGMA = { width: 1280, height: 800 }
const DAY = fixtures.today[0]!.title
// 1 PM on the fixtures' day, in Phoenix (UTC-7): the hour fixtures.hour opens.
const ONE_PM = Date.parse('2031-03-04T20:00:00Z')

test('Ask Daylens opens beside Today, answers a follow-up, and closes with Today still there', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d, FIGMA)
    const main = d.window.getByRole('main')
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(DAY)
    const panel = d.window.getByRole('complementary', { name: 'Ask Daylens' })
    const toggle = d.window.getByRole('button', { name: 'Ask Daylens', exact: true })
    await expect(panel).toBeVisible()
    // Under the 38px titlebar, inside the sheet's 1px edge.
    // The dock grows in, so its size is read once it settles.
    await expect.poll(() => panel.boundingBox()).toMatchObject({ width: 360, height: FIGMA.height - 39 })
    await expect.poll(async () => (await main.boundingBox())!.width).toBe(FIGMA.width - 232 - 1 - 360)
    const field = panel.getByRole('textbox', { name: 'Ask Daylens' })
    const send = panel.getByRole('button', { name: 'Send', exact: true })
    await expect(field).toBeFocused()
    await field.clear()
    await expect(field).toHaveValue('')
    await expect(send).toBeDisabled()
    await field.fill('   ')
    await expect(send).toBeDisabled()

    const exchanges = panel.locator('.ask-exchange')
    await expect(panel.getByRole('button', { name: today.question })).toBeVisible()
    await panel.getByRole('button', { name: yesterday.question }).click()
    await expect(field).toBeFocused()
    await expect(field).toHaveValue('')
    await shows(exchanges.nth(0), [yesterday.question, yesterday.expect[0]!])
    await field.fill('What did I just do?')
    await send.click()
    await shows(exchanges.nth(1), ['What did I just do?', today.expect[3]!])
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(DAY)
    await d.window.screenshot({ path: info.outputPath('ask-panel.png'), animations: 'disabled' })

    await field.press('Escape')
    await expect(panel).toHaveCount(0)
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(DAY)

    await toggle.click()
    await expect(exchanges).toHaveCount(2)
    await toggle.click()
    await expect(panel).toHaveCount(0)
    await toggle.click()
    await panel.getByRole('button', { name: 'Close Ask Daylens', exact: true }).click()
    await expect(panel).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Ask previews, applies and undoes edits to the Zoom call and pricing memo', async () => {
  const d = await launch()
  try {
    await sized(d, FIGMA)
    const panel = d.window.getByRole('complementary', { name: 'Ask Daylens' })
    const field = panel.getByRole('textbox', { name: 'Ask Daylens' })
    const shot = async (name: string) => test.info().attach(name, {
      body: await d.window.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled', scale: 'css' }), contentType: 'image/png',
    })
    const read = (start: number) => d.window.evaluate(async start => {
      const { daylens } = window as unknown as { daylens: { query(q: { q: 'day'; date: string }): Promise<DayView> } }
      const day = await daylens.query({ q: 'day', date: '2031-03-04' })
      const { title, summary, edited } = day.hours.find(hour => hour.start_ms === start)!
      return { title, summary, edited }
    }, start)
    const call = ONE_PM - 2 * 3_600_000
    const memo = ONE_PM - 3 * 3_600_000
    for (const [start, question, change] of [
      [call, 'Add Aline from Nyungwe to the 11:00 call', 'Aline from Nyungwe joined the call.'],
      [memo, 'Assign the 10:00 block to client Nyungwe and project Audit', 'Client: Nyungwe · Project: Audit'],
    ] as const) {
      const block = d.window.locator(`.ent-block[data-hour="${start}"]`)
      await block.scrollIntoViewIfNeeded()
      const before = await read(start)
      expect(before.edited).toBe(false)
      expect(before.summary).toContain(start === call ? 'Zoom' : 'spring pricing memo')
      const summary = (start === call ? [before.summary, change] : [change, before.summary]).join('\n')
      await field.fill(question)
      await field.press('Enter')
      const reply = panel.locator('.ask-exchange').last()
      await expect(reply.getByText('Preview', { exact: true })).toBeVisible()
      await expect(reply.locator('.ask-edit-summary')).toHaveText(summary)
      expect(await read(start)).toEqual(before)
      if (start === call) await shot('edit-preview')

      await reply.getByRole('button', { name: 'Apply', exact: true }).click()
      await expect(reply.getByText('Hour updated', { exact: true })).toBeVisible()
      await expect(block).toContainText(change)
      await expect.poll(() => read(start)).toEqual({ ...before, summary, edited: true })
      if (start === call) await shot('edit-applied')

      await reply.getByRole('button', { name: 'Undo', exact: true }).click()
      await expect(reply.getByText('Edit undone', { exact: true })).toBeVisible()
      await expect(block).not.toContainText(change)
      await expect.poll(() => read(start)).toEqual(before)
      if (start === call) await shot('edit-undone')
    }
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a follow-up carries every exchange before it, whole, and a cited hour opens in Today beside the panel', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d, FIGMA)
    const main = d.window.getByRole('main')
    await expect(main.getByRole('heading', { level: 1 })).toHaveText(DAY)
    // Intercept only Ask on the next load. Today and the cited hour still read the fixture data.
    const pending = 'What else happened?'
    await d.app.evaluate(({ MessageChannelMain, BrowserWindow }, { hour, pending }) => {
      const asked: unknown[] = []
      ;(globalThis as { asked?: unknown[] }).asked = asked
      const contents = BrowserWindow.getAllWindows()[0]!.webContents
      const post = contents.postMessage.bind(contents)
      contents.postMessage = (channel, message, transfer) => {
        const reader = transfer?.[0]
        if (channel !== 'reader-port' || !reader) return post(channel, message, transfer)
        const { port1, port2 } = new MessageChannelMain()
        let delayed: unknown
        reader.on('message', ({ data }) => port1.postMessage(data))
        port1.on('message', ({ data }) => {
          if (data.query.q !== 'ask') return reader.postMessage(data)
          asked.push(data.query)
          const text = `Answer ${asked.length}. ${'Most of it went to the pricing memo. '.repeat(24)}`.trim()
          const none = { pages: [], files: [], windows: [], hours: [], more: [], looser: false }
          const reply = { id: data.id, ok: true, result: { kind: 'answer', statements: [{ text, cites: [{ kind: 'hour', start_wall_ms: hour, title: null }] }], visual: null, dropped: 0, withdrawn: 0, results: none, stamp: { changes: 1, deletions: 0 } } }
          if (data.query.question === pending) {
            delayed = reply
            return
          }
          if (delayed) port1.postMessage(delayed)
          port1.postMessage(reply)
        })
        reader.start()
        port1.start()
        post(channel, message, [port2])
      }
    }, { hour: ONE_PM, pending })

    await d.window.reload()
    const panel = d.window.getByRole('complementary', { name: 'Ask Daylens' })
    const field = panel.getByRole('textbox', { name: 'Ask Daylens' })
    const questions = ['What did I do on the pricing memo?', 'And before that?', 'How long did that take?', 'Who was on the call?', 'And yesterday?']
    for (const [i, q] of questions.entries()) {
      await field.fill(q)
      await field.press('Enter')
      await shows(panel.locator('.ask-exchange').nth(i), [q, `Answer ${i + 1}.`])
    }

    const latestQuery = () => d.app.evaluate(() => (globalThis as { asked?: { question: string; earlier: { question: string; answer: string | null }[] }[] }).asked!.at(-1)!)
    const last = await latestQuery()
    expect(last.question).toBe(questions.at(-1))
    expect(last.earlier.map((e) => e.question)).toEqual(questions.slice(0, -1))
    expect(last.earlier.every((e, i) => e.answer!.startsWith(`Answer ${i + 1}.`) && e.answer!.length > 600)).toBe(true)

    const openLatestCitation = async () => {
      const citation = panel.locator('.ask-exchange').last().getByRole('button', { name: '1 PM', exact: true })
      await expect(citation).toBeInViewport({ ratio: 1 })
      await citation.click()
    }
    const block = main.locator(`.ent-block[data-hour="${ONE_PM}"]`)
    await openLatestCitation()
    await expect(block).toHaveAttribute('aria-expanded', 'true')
    await shows(d.window.getByRole('dialog', { name: fixtures.hour.open }), fixtures.hour.expect)
    await expect(panel).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('ask-panel-follow-ups.png'), animations: 'disabled' })

    await sized(d)
    await expect(panel).toHaveCount(0)
    await block.click()
    await expect(block).toHaveAttribute('aria-expanded', 'false')
    const width = (await main.boundingBox())!.width
    await d.window.getByRole('button', { name: 'Ask Daylens', exact: true }).click()
    await expect(panel.locator('.ask-exchange')).toHaveCount(questions.length)
    expect((await main.boundingBox())!.width).toBe(width)
    await openLatestCitation()
    await expect(panel).toHaveCount(0)
    await expect(block).toHaveAttribute('aria-expanded', 'true')

    await d.window.getByRole('button', { name: 'Ask Daylens', exact: true }).click()
    const exchanges = panel.locator('.ask-exchange')
    await expect(exchanges).toHaveCount(questions.length)
    await field.fill(pending)
    await field.press('Enter')
    await expect(exchanges.last()).toContainText(pending)
    await field.fill('An unfinished question')
    const reset = panel.getByRole('button', { name: 'New chat' })
    await reset.click()
    await expect(exchanges).toHaveCount(0)
    await expect(reset).toHaveCount(0)
    await expect(field).toHaveValue('')
    await expect(field).toBeFocused()
    await field.fill(today.question)
    await field.press('Enter')
    await shows(exchanges, [today.question, `Answer ${questions.length + 2}.`])
    await expect(exchanges).toHaveCount(1)
    expect(await latestQuery()).toMatchObject({ question: today.question, earlier: [] })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Ask follows the reader and shows the first sentence before the next paint', async () => {
  const d = await launch()
  try {
    await sized(d, FIGMA)
    const panel = d.window.getByRole('complementary', { name: 'Ask Daylens' })
    const field = panel.getByRole('textbox', { name: 'Ask Daylens' })
    await expect(field).toBeVisible()
    const reader = await d.app.evaluateHandle(({ MessageChannelMain, BrowserWindow }) => {
      const { port1, port2 } = new MessageChannelMain()
      const question = new Promise<{ id: number; query: { ask_id: number } }>(resolve => {
        port1.on('message', ({ data }) => {
          if (data.query.q === 'ask') resolve(data)
        })
      })
      port1.start()
      BrowserWindow.getAllWindows()[0]!.webContents.postMessage('reader-port', null, [port2])
      return { port: port1, question }
    })
    await field.fill('What did I write this morning?')
    await field.press('Enter')
    const motion = panel.locator('.ask-motion')
    const status = panel.getByRole('status')
    await expect(status).toHaveText('Working out your question')
    await expect(motion.locator('[data-active=true]')).toHaveText('Working out your question')
    await expect(motion).toHaveAttribute('aria-hidden', 'true')
    await reader.evaluate(async ({ port, question }) => port.postMessage({ e: 'ask_reading', ask_id: (await question).query.ask_id }))
    await expect(status).toHaveText('Reading your day')
    await expect(motion.locator('[data-active=true]')).toHaveText('Reading your day')
    await d.window.emulateMedia({ reducedMotion: 'reduce' })
    expect(await motion.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0)

    const firstPaint = await d.window.evaluateHandle(() => {
      const { daylens } = window as unknown as { daylens: { onReader(fn: (event: { e: string }) => void): () => void } }
      return { text: new Promise(resolve => {
        const off = daylens.onReader(event => {
          if (event.e !== 'ask') return
          off()
          requestAnimationFrame(() => resolve(document.querySelector('.ask-sentence')?.textContent?.trim()))
        })
      }) }
    })
    const text = 'You wrote the pricing memo.'
    await reader.evaluate(async ({ port, question }, text) => {
      port.postMessage({ e: 'ask', ask_id: (await question).query.ask_id, statement: { text, cites: [] } })
    }, text)
    expect(await firstPaint.evaluate(paint => paint.text)).toBe(text)
    await expect(status).toHaveText('Writing')
    await expect(motion.locator('.ask-mark.writing')).toBeVisible()
    await reader.evaluate(async ({ port, question }) => port.postMessage({ id: (await question).id, ok: true, result: { kind: 'withdrawn' } }))
    await expect(motion).toHaveCount(0)
    await expect(status).toBeEmpty()
    await expect(panel).not.toContainText(text)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
