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

type Daylens = Awaited<ReturnType<typeof launch>>

// Stands in for the reader: asks on Ask, then sends its sentences one at a time and its answer whenever the test says.
async function asking(d: Daylens, question: string) {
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
  await d.window.getByPlaceholder('Ask Daylens').fill(question)
  await d.window.getByRole('main').getByRole('button', { name: 'Send', exact: true }).click()
  const none = { pages: [], files: [], windows: [], hours: [], more: [], looser: false }
  return {
    say: (statement: unknown) => reader.evaluate(async ({ port, question }, statement) => port.postMessage({ e: 'ask', ask_id: (await question).query.ask_id, statement }), statement),
    answer: (statements: unknown[], visual: unknown = null) =>
      reader.evaluate(async ({ port, question }, result) => port.postMessage({ id: (await question).id, ok: true, result }), { kind: 'answer', statements, visual, dropped: 0, withdrawn: 0, results: none, stamp: { changes: 1, deletions: 0 } }),
  }
}

const hour = Date.parse(fixtures.now) - 2 * 3_600_000
const memo = { kind: 'hour', start_wall_ms: hour, end_wall_ms: hour + 3_600_000, hour_id: null, title: 'Spring pricing memo', open: null }
const page = (name: string) => ({ kind: 'page', title: name, url: `https://${name.toLowerCase()}.example/`, file: null, app_name: 'Google Chrome', open: null })
const kestrel = { ...page('Kestrel'), title: 'Per-seat or usage pricing? – Kestrel', url: 'https://kestrel.example/pricing' }

test('each source chip rises in as the sentence that cites it arrives, and stays when the answer is complete', async () => {
  const d = await launch()
  try {
    await sized(d)
    await screen(d.window, 'Ask Daylens')
    await d.window.evaluate(() => {
      const risen: string[] = []
      Object.assign(globalThis, { risen })
      document.addEventListener('animationstart', (e) => {
        if (e.animationName === 'chip-in') risen.push((e.target as HTMLElement).textContent ?? '')
      })
    })
    const risen = () => d.window.evaluate(() => (globalThis as unknown as { risen: string[] }).risen)
    const first = { text: 'You worked on the spring pricing memo.', cites: [memo] }
    const second = { text: 'You also read Kestrel’s post on pricing.', cites: [memo, kestrel] }
    const { say, answer } = await asking(d, 'What did I do this afternoon?')
    const chips = d.window.locator('.ask-exchange .ask-chip')

    await say(first)
    await expect(chips).toHaveCount(1)
    await expect(d.window.locator('.ask-motion')).toBeVisible()
    await expect.poll(async () => (await risen()).length).toBe(1)
    await say(second)
    await expect(chips).toHaveCount(2)
    await expect(chips.nth(1)).toContainText('Kestrel')
    await expect.poll(async () => (await risen()).length).toBe(2)

    await answer([first, second])
    await expect(d.window.locator('.ask-motion')).toHaveCount(0)
    await expect(chips).toHaveCount(2)
    expect(await risen()).toHaveLength(2)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('chips that arrive together follow one another across sentences, none waiting more than 120ms', async () => {
  const d = await launch()
  try {
    await sized(d)
    await screen(d.window, 'Ask Daylens')
    const { answer } = await asking(d, 'What did I read this afternoon?')
    const [a, b, c, e, f] = ['Alder', 'Birch', 'Cedar', 'Elm', 'Fir'].map(page)
    await answer([
      { text: 'You read three posts on pricing.', cites: [a, b, c] },
      { text: 'Then two on hiring.', cites: [e, f] },
    ])
    const chips = d.window.locator('.ask-exchange .ask-chip')
    await expect(chips).toHaveCount(5)
    expect(await chips.evaluateAll((els) => els.map((el) => getComputedStyle(el).animationDelay))).toEqual(['0s', '0.04s', '0.08s', '0.12s', '0.12s'])
    // A chip is opaque, so a card it glides past never shows through it.
    expect(await chips.first().evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a focused chip that the card takes hands focus to the card\'s control for the same page', async () => {
  const d = await launch()
  try {
    await sized(d)
    await screen(d.window, 'Ask Daylens')
    const docs = { ...page('Docs'), title: 'Spring pricing memo – Google Docs', url: 'https://docs.example/memo' }
    const said = [{ text: 'You worked on the spring pricing memo.', cites: [memo, docs, kestrel] }]
    const { say, answer } = await asking(d, 'What did I do this afternoon?')
    const chips = d.window.locator('.ask-exchange .ask-chip')
    await say(said[0])
    await expect(chips).toHaveCount(3)
    await chips.nth(1).focus()
    await answer(said, { kind: 'thing', thing: { cite: docs, app_id: null, from_wall_ms: hour + 60_000, to_wall_ms: hour + 1_800_000 } })
    await expect(chips).toHaveCount(2)
    await expect(chips.nth(1)).toContainText('Kestrel')
    await expect(d.window.locator('.ask-thing .source-main')).toBeFocused()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
