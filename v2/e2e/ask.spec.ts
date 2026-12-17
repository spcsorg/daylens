// Ask's thread without a key, on the pricing world: each question is searched on its own, so one about now after a
// question about yesterday shows today.
import { test, expect } from '@playwright/test'
import { close, launch, screen, shows, sized, takeErrors } from './daylens.ts'
import type { AskQuery, AskResult } from '../app/shared/ai.ts'
import fixtures from './fixtures.json' with { type: 'json' }

const [today, yesterday] = fixtures.ask as [(typeof fixtures.ask)[number], (typeof fixtures.ask)[number]]

test('"What did I just do?" after a question about yesterday shows today', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    await screen(d.window, 'Ask Daylens')
    const exchanges = d.window.locator('.ask-exchange')
    await d.window.getByRole('main').getByRole('button', { name: yesterday.question, exact: true }).click()
    await shows(exchanges.nth(0), [yesterday.expect[0]!])
    await d.window.getByPlaceholder('Ask Daylens').fill('What did I just do?')
    await d.window.getByRole('main').getByRole('button', { name: 'Send', exact: true }).click()
    await shows(exchanges.nth(1), ['What did I just do?', today.expect[3]!])
    await expect(exchanges.nth(1).getByText(yesterday.expect[0]!, { exact: true })).toHaveCount(0)
    await d.window.screenshot({ path: info.outputPath('just-now.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})


test('a provider credit failure leaves matching search results and a useful error', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d)
    await screen(d.window, 'Ask Daylens')
    const found = await d.window.evaluate(() => (window as unknown as { daylens: { query(q: AskQuery): Promise<AskResult> } }).daylens.query({ q: 'ask', ask_id: 0, question: 'pricing memo', asked_at: Date.now(), earlier: [] }))
    // Inject the provider error at the reader boundary, keeping the real local search results.
    await d.app.evaluate(({ MessageChannelMain, BrowserWindow }, found) => {
      const { port1, port2 } = new MessageChannelMain()
      port1.on('message', ({ data }) => {
        if (data.query.q === 'ask') port1.postMessage({ id: data.id, ok: true, result: { ...found, kind: 'failed', message: 'The provider did not answer: credit balance is too low' } })
      })
      port1.start()
      BrowserWindow.getAllWindows()[0]!.webContents.postMessage('reader-port', null, [port2])
    }, found)
    await d.window.getByPlaceholder('Ask Daylens').fill('pricing memo')
    await d.window.getByRole('main').getByRole('button', { name: 'Send', exact: true }).click()
    await expect(d.window.getByRole('alert')).toContainText('out of credit')
    await expect(d.window.locator('.ask-exchange .ask-found')).toBeVisible()
    await expect(d.window.locator('.ask-exchange')).toContainText('Spring pricing memo')
    await d.window.screenshot({ path: info.outputPath('provider-failure.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('each source chip rises in as the sentence that cites it arrives, and stays when the answer is complete', async () => {
  const d = await launch()
  try {
    await sized(d)
    await screen(d.window, 'Ask Daylens')
    const reader = await d.app.evaluateHandle(({ MessageChannelMain, BrowserWindow }) => {
      const { port1, port2 } = new MessageChannelMain()
      const question = new Promise<{ id: number; query: { ask_id: number } }>((resolve) => {
        port1.on('message', ({ data }) => {
          if (data.query.q === 'ask') resolve(data)
        })
      })
      port1.start()
      BrowserWindow.getAllWindows()[0]!.webContents.postMessage('reader-port', null, [port2])
      return { port: port1, question }
    })
    await d.window.evaluate(() => {
      const risen: string[] = []
      Object.assign(globalThis, { risen })
      document.addEventListener('animationstart', (e) => {
        if (e.animationName === 'chip-in') risen.push((e.target as HTMLElement).textContent ?? '')
      })
    })
    const risen = () => d.window.evaluate(() => (globalThis as unknown as { risen: string[] }).risen)
    const hour = Date.parse(fixtures.now) - 2 * 3_600_000
    const memo = { kind: 'hour', start_wall_ms: hour, end_wall_ms: hour + 3_600_000, hour_id: null, title: 'Spring pricing memo', open: null }
    const kestrel = { kind: 'page', title: 'Per-seat or usage pricing? – Kestrel', url: 'https://kestrel.example/pricing', file: null, app_name: 'Google Chrome', open: null }
    const first = { text: 'You worked on the spring pricing memo.', cites: [memo] }
    const second = { text: 'You also read Kestrel’s post on pricing.', cites: [memo, kestrel] }
    await d.window.getByPlaceholder('Ask Daylens').fill('What did I do this afternoon?')
    await d.window.getByRole('main').getByRole('button', { name: 'Send', exact: true }).click()
    const chips = d.window.locator('.ask-exchange .ask-chip')
    const say = (statement: unknown) => reader.evaluate(async ({ port, question }, statement) => port.postMessage({ e: 'ask', ask_id: (await question).query.ask_id, statement }), statement)

    await say(first)
    await expect(chips).toHaveCount(1)
    await expect(d.window.locator('.ask-motion')).toBeVisible()
    await expect.poll(async () => (await risen()).length).toBe(1)
    await say(second)
    await expect(chips).toHaveCount(2)
    await expect(chips.nth(1)).toContainText('Kestrel')
    await expect.poll(async () => (await risen()).length).toBe(2)

    const none = { pages: [], files: [], windows: [], hours: [], more: [], looser: false }
    await reader.evaluate(async ({ port, question }, result) => port.postMessage({ id: (await question).id, ok: true, result }), { kind: 'answer', statements: [first, second], visual: null, dropped: 0, withdrawn: 0, results: none, stamp: { changes: 1, deletions: 0 } })
    await expect(d.window.locator('.ask-motion')).toHaveCount(0)
    await expect(chips).toHaveCount(2)
    expect(await risen()).toHaveLength(2)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
