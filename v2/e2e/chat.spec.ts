// Chat in the real app on the pricing world, with a stand-in for Claude Code: choosing an AI, an answer with its sources,
// stop and retry, a limit, conversations kept and deleted, and the coding agents beside them.
import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch, openSearch, screen, sized, takeErrors, type Daylens } from './daylens.ts'
import { fakeClaude } from './fakeClaude.ts'

const main = (d: Daylens) => d.window.getByRole('main')
const bar = (d: Daylens) => d.window.getByRole('banner')
const recent = (d: Daylens) => bar(d).getByRole('region', { name: 'Recent chats' })
const recentButton = (d: Daylens) => bar(d).getByRole('button', { name: 'Recent chats', exact: true })

async function chatting(appearance: 'light' | 'dark' = 'light'): Promise<Daylens> {
  const d = await launch({ appearance }, fakeClaude)
  // Playwright shows every page in light unless told not to; the app's own setting decides.
  await d.window.emulateMedia({ colorScheme: null })
  expect(await d.window.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(appearance === 'dark')
  await sized(d, { width: 1000, height: 640 })
  await screen(d.window, 'Chat')
  await main(d).getByRole('button', { name: 'Use Claude Code' }).click()
  return d
}

async function ask(d: Daylens, question: string): Promise<void> {
  await main(d).getByLabel('Ask anything').fill(question)
  await main(d).getByRole('button', { name: 'Send', exact: true }).click()
}

for (const appearance of ['light', 'dark'] as const)
  test(`a question is answered from the record, with sources, and kept (${appearance})`, async ({}, info) => {
    const d = await chatting(appearance)
    const picture = (name: string) => d.window.screenshot({ path: info.outputPath(`${name}-${appearance}.png`), animations: 'disabled' })
    try {
      await picture('chat-empty')
      await expect(main(d).getByRole('button', { name: 'Send', exact: true })).toHaveCSS('opacity', '0.35')
      await main(d).getByRole('button', { name: /Opus 5\.6/ }).click()
      await expect(d.window.getByRole('dialog', { name: 'Model' }).getByRole('radio', { name: 'Haiku 5.5' })).toBeVisible()
      await picture('chat-model')
      await d.window.keyboard.press('Escape')
      await ask(d, 'What did I do\ntoday?')
      const turn = main(d).locator('.chat-turn')
      await expect(turn.locator('.chat-answer p')).toHaveText([/^Today was mostly the spring pricing memo\.$/, /^Spring pricing memo: you worked on the draft\W*1\W*$/, /^Harbor Studio invoice: you had it open\W*2\W*$/])
      // It came all at once and is already over, yet its words still take turns to appear, each point's dot with its first
      // word and the sources after the last.
      const waits = await turn.evaluate((t) => {
        const wait = (e: Element, part?: string) => parseFloat(getComputedStyle(e, part).animationDelay)
        const points = [...t.querySelectorAll('[data-point]')]
        return { words: [...t.querySelectorAll('.chat-answer p > *')].map((w) => wait(w)), dots: points.map((p) => wait(p, '::before')), firsts: points.map((p) => wait(p.firstElementChild!)), sources: wait(t.querySelector('.chat-rows')!) }
      })
      expect(new Set(waits.words).size).toBeGreaterThan(10)
      expect(waits.dots).toEqual(waits.firsts)
      expect(waits.sources).toBeGreaterThanOrEqual(waits.words.at(-1)! - 0.1)
      const sources = turn.getByRole('list', { name: 'Sources' }).getByRole('listitem')
      await expect(sources).toHaveText([/Spring pricing memo/, /Invoice 1042/])
      await picture('chat-answer')
      // Coming back to it later, nothing is written again.
      await screen(d.window, 'Today')
      await screen(d.window, 'Chat')
      await expect(turn.locator('.chat-answer')).toBeVisible()
      await expect(main(d).locator('.fresh')).toHaveCount(0)
      // A number is a badge raised over the line, the full stop sits against it, and no line is taller for it.
      const badge = await turn.locator('.chat-cite').first().evaluate((cite) => {
        const [b, stop] = [cite.getBoundingClientRect(), cite.parentElement!.lastElementChild!.getBoundingClientRect()]
        const p = cite.closest('p')!
        return { gap: stop.left - b.right, raised: stop.bottom - b.bottom, spare: p.offsetHeight % parseFloat(getComputedStyle(p).lineHeight) }
      })
      expect(Math.abs(badge.gap)).toBeLessThan(1)
      expect(badge.raised).toBeGreaterThan(2)
      expect(badge.spare).toBe(0)
      // A conversation taller than the window scrolls by itself: the composer stays where it is.
      for (const n of [2, 3, 4]) {
        await ask(d, `And again, ${n}: what did I do today?`)
        await expect(turn).toHaveCount(n)
        await expect(turn.last().getByRole('button', { name: 'Retry' })).toBeVisible()
      }
      const field = (await main(d).getByLabel('Ask anything').boundingBox())!
      expect(field.y).toBeGreaterThan(520)

      // Kept across a restart of the window, renamed in place, and gone when deleted.
      await d.window.reload()
      await screen(d.window, 'Chat')
      await recentButton(d).click()
      await recent(d).getByRole('button', { name: 'What did I do today?', exact: true }).click()
      await expect(recent(d)).toHaveCount(0)
      await expect(turn).toHaveCount(4)
      await expect(turn.first().locator('.chat-answer')).toContainText('Today was mostly the spring pricing memo.')
      // Clicking away from a name keeps what was typed, closes the list and leaves the focus where it went.
      await recentButton(d).click()
      await recent(d).getByRole('button', { name: 'Rename What did I do today?' }).click()
      await recent(d).getByLabel('Chat name').fill('Memo day')
      await main(d).getByLabel('Ask anything').click()
      await expect(recent(d)).toHaveCount(0)
      await expect(main(d).getByLabel('Ask anything')).toBeFocused()
      await recentButton(d).click()
      await recent(d).getByRole('button', { name: 'Rename Memo day' }).click()
      // Escape leaves the name, not the list.
      await recent(d).getByLabel('Chat name').fill('Something else')
      await d.window.keyboard.press('Escape')
      await expect(recent(d).getByRole('button', { name: 'Rename Memo day' })).toBeFocused()
      await d.window.keyboard.press('Enter')
      await recent(d).getByLabel('Chat name').fill('Pricing memo day')
      await d.window.keyboard.press('Enter')
      const saved = recent(d).getByRole('button', { name: 'Pricing memo day', exact: true })
      await expect(saved).toBeVisible()
      await expect(recent(d).getByRole('button', { name: 'Rename Pricing memo day' })).toBeFocused()
      await recent(d).getByRole('button', { name: 'Delete Pricing memo day' }).click()
      await recent(d).getByRole('button', { name: 'Delete', exact: true }).click()
      await expect(recent(d)).toHaveText('No chats yet')
      await expect(main(d).getByRole('heading', { name: 'What do you want to know?' })).toBeVisible()
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })

test('an answer can be stopped and asked again, a limit says when it resets, and no connection says so', async ({}, info) => {
  const d = await chatting()
  try {
    await ask(d, 'Tell me slowly')
    await expect(main(d).locator('.chat-answer')).toHaveText('You worked on the spring')
    await main(d).getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(main(d).getByText(/^Stopped after \d+s$/)).toBeVisible()
    await expect(main(d).locator('.chat-answer')).toHaveText('You worked on the spring')
    await main(d).getByRole('button', { name: 'Retry', exact: true }).click()
    await main(d).getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(main(d).locator('.chat-turn')).toHaveCount(1)
    await bar(d).getByRole('button', { name: 'New chat', exact: true }).click()
    await ask(d, 'Am I at my limit?')
    await expect(main(d).getByRole('alert')).toContainText(/Claude Code is at its limit until 6:3\d PM/)
    await d.window.screenshot({ path: info.outputPath('chat-limit.png'), animations: 'disabled' })
    await bar(d).getByRole('button', { name: 'New chat', exact: true }).click()
    await ask(d, 'Am I offline?')
    await expect(main(d).getByRole('alert')).toContainText('Can’t reach Claude')
    await expect(main(d).getByRole('alert').getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('the keyboard stops an answer and starts a chat, and a question sent mid-answer waits its turn', async ({}, info) => {
  const d = await chatting()
  const field = main(d).getByLabel('Ask anything')
  try {
    await ask(d, 'Tell me slowly')
    await expect(main(d).locator('.chat-answer')).toHaveText('You worked on the spring')
    await field.fill('And the invoice?')
    await field.press('Enter')
    await expect(field).toHaveValue('')
    await expect(main(d).locator('.chat-waiting')).toHaveText('And the invoice?')
    await d.window.screenshot({ path: info.outputPath('chat-waiting.png'), animations: 'disabled' })
    // Stopped from anywhere, not only the box; the question waiting comes back to be changed or sent.
    // With the list open, Escape closes the list and the answer goes on.
    await recentButton(d).click()
    await d.window.keyboard.press('Escape')
    await expect(recent(d)).toHaveCount(0)
    await expect(recentButton(d)).toBeFocused()
    await expect(main(d).getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
    await d.window.keyboard.press('Escape')
    await expect(main(d).getByText(/^Stopped after \d+s$/)).toBeVisible()
    await expect(field).toHaveValue('And the invoice?')
    await d.window.keyboard.press('ControlOrMeta+n')
    await expect(main(d).getByRole('heading', { name: 'What do you want to know?' })).toBeVisible()
    await expect(field).toHaveValue('')
    await recentButton(d).click()
    await recent(d).getByRole('button', { name: 'Tell me slowly', exact: true }).click()
    await expect(field).toHaveValue('And the invoice?')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('an answer that lands while the person is on another screen puts a dot on Chat until they look', async ({}, info) => {
  const d = await chatting()
  const place = d.window.getByRole('navigation').getByRole('button', { name: /^Chat/ })
  try {
    await ask(d, 'What did I do today, shortly?')
    await screen(d.window, 'Today')
    await expect(place).not.toHaveAccessibleName(/answer ready/)
    await expect(place).toHaveAccessibleName(/^Chat, answer ready/)
    await expect(place.locator('.nav-dot')).toHaveCSS('opacity', '1')
    await d.window.screenshot({ path: info.outputPath('chat-ready.png'), animations: 'disabled' })
    await place.click()
    await expect(main(d).locator('.chat-answer')).toContainText('Today was mostly the spring pricing memo.')
    // This one took a while, so what it did in that time is there to open.
    await main(d).getByRole('button', { name: /^Worked for/ }).click()
    await expect(main(d).getByText('Looked at today')).toBeVisible()
    await expect(place).not.toHaveAccessibleName(/answer ready/)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Report opens an email with nothing of theirs in it, and always gives the address', async ({}, info) => {
  const d = await chatting()
  const mail = await d.app.evaluateHandle(({ shell }) => {
    const mail = { works: true, opened: [] as string[] }
    shell.openExternal = async (url) => {
      mail.opened.push(url)
      if (!mail.works) throw new Error('no application')
    }
    return mail
  })
  try {
    await ask(d, 'What did I do today?')
    const report = main(d).getByRole('button', { name: 'Report', exact: true })
    const address = d.window.getByText('Write to hello@christian-tonny.dev')
    await expect(report).toBeVisible()
    await report.click()
    await expect.poll(() => mail.evaluate((m) => m.opened)).toEqual(['mailto:hello@christian-tonny.dev?subject=An%20answer%20in%20Daylens'])
    // Windows says an email app opened when it has none, so what it says changes nothing here.
    await expect(address).toBeVisible()
    await expect(d.window.getByRole('button', { name: 'Copy', exact: true }).last()).toBeVisible()
    await d.window.screenshot({ path: info.outputPath('chat-report.png'), animations: 'disabled' })
    await expect(address).toBeHidden({ timeout: 10_000 })
    await mail.evaluate((m) => void (m.works = false))
    await report.click()
    await expect(address).toBeVisible()
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

for (const appearance of ['light', 'dark'] as const)
  test(`a total opens the time it counts, over the same days (${appearance})`, async ({}, info) => {
    const d = await chatting(appearance)
    try {
      await ask(d, 'How long was I in my browser altogether?')
      const sources = main(d).getByRole('list', { name: 'Sources' })
      await expect(sources).toContainText('Google Chrome')
      await expect(sources).toContainText('Google Docs')
      await expect(main(d).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
      await d.window.screenshot({ path: info.outputPath(`chat-total-${appearance}.png`), animations: 'disabled' })
      const said = Number(/spent (\d+) minutes/.exec(await main(d).locator('.chat-answer').innerText())![1])
      await sources.getByRole('button', { name: /Google Chrome/ }).click()
      const time = d.window.getByRole('dialog', { name: 'Google Chrome' })
      await expect(time.locator('.pg-total strong')).toHaveText(`${Math.floor(said / 60)}h ${said % 60}m`)
      await expect(time.getByRole('heading', { name: 'Google Chrome, by day' })).toBeVisible()
      await expect(time.getByRole('button', { name: 'Close' })).toBeFocused()
      await time.screenshot({ path: info.outputPath(`chat-total-open-${appearance}.png`), animations: 'disabled' })
      await d.window.keyboard.press('Escape')
      await expect(time).toHaveCount(0)
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })

for (const appearance of ['light', 'dark'] as const)
  test(`asked to visualize something, the answer has a page that opens, saves and stands on its own (${appearance})`, async ({}, info) => {
    const d = await chatting(appearance)
    const files = await d.app.evaluateHandle(({ dialog, shell }, saveAt) => {
      const files = { opened: '' }
      shell.openPath = async (file) => ((files.opened = file), '')
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: saveAt })) as typeof dialog.showSaveDialog
      return files
    }, path.join(d.world.root, 'saved.html'))
    try {
      await ask(d, 'Can you create an HTML document to visualize where I spend most of my time from all the records that you have on me?')
      const card = main(d).getByRole('region', { name: 'Where my time goes' })
      await expect(card.getByRole('heading', { name: 'What it was for' })).toBeVisible()
      await expect(card.locator('.pg-group').filter({ hasText: 'Writing' })).toHaveCount(1)
      await expect(card.getByText('Other', { exact: true })).toBeVisible()
      await expect(main(d).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
      await d.window.screenshot({ path: info.outputPath(`chat-page-${appearance}.png`), animations: 'disabled' })
      await card.getByRole('button', { name: 'Show all of it' }).click()
      await expect(card.getByRole('button', { name: 'Show less' })).toBeVisible()
      // Taller than the window, so the picture is of what the window shows from the card's top.
      await card.evaluate((e) => e.scrollIntoView({ block: 'start', behavior: 'instant' }))
      await d.window.screenshot({ path: info.outputPath(`chat-page-open-${appearance}.png`), animations: 'disabled' })

      await card.getByRole('button', { name: 'Open in browser' }).click()
      await expect.poll(() => files.evaluate((f) => f.opened)).toMatch(/Where my time goes\.html$/)
      await card.getByRole('button', { name: 'Save', exact: true }).click()
      const opened = readFileSync(await files.evaluate((f) => f.opened), 'utf8')
      // The file can be there before all of it is written.
      await expect.poll(() => existsSync(path.join(d.world.root, 'saved.html')) && readFileSync(path.join(d.world.root, 'saved.html'), 'utf8')).toBe(opened)
      const html = opened
      expect(html).toContain("default-src 'none'")
      expect(html).not.toMatch(/<script|https?:\/\/|daylens-icon:/)

      // On its own, with nothing of the app around it.
      const alone = d.app.context().waitForEvent('page')
      await d.app.evaluate(({ BrowserWindow }, file) => void new BrowserWindow({ width: 900, height: 1400, show: false }).loadFile(file), path.join(d.world.root, 'saved.html'))
      const file = await alone
      await file.emulateMedia({ colorScheme: appearance })
      await expect(file.getByRole('heading', { name: 'Where my time goes' })).toBeVisible()
      // Set in the system's face, with Geist carried inside for a computer that has neither San Francisco nor Segoe UI.
      expect(await file.getByRole('heading', { name: 'Where my time goes' }).evaluate((h) => getComputedStyle(h).fontFamily.split(',')[0])).toBe('-apple-system')
      expect(await file.evaluate(() => document.fonts.load('13px Geist').then((faces) => faces.length))).toBe(1)
      // Windows never draws a hidden window, so there is no picture of it there.
      if (process.platform !== 'win32') await file.screenshot({ path: info.outputPath(`chat-page-alone-${appearance}.png`), fullPage: true })

      // Asking again changes it.
      await ask(d, 'Make it a pie, and leave out Zoom')
      const pie = main(d).getByRole('region', { name: 'Where my time goes, without Zoom' })
      await expect(pie.locator('.pg header p')).toContainText('Without Zoom')
      await expect(pie.locator('.pg-ring circle').first()).toBeAttached()
      await expect(pie.locator('.pg section').getByTitle(/Zoom/)).toHaveCount(0)
      await expect(main(d).locator('.chat-turn').last().getByRole('button', { name: 'Retry', exact: true })).toBeAttached()
      await pie.getByRole('button', { name: 'Show all of it' }).click()
      await pie.evaluate((e) => e.scrollIntoView({ block: 'start', behavior: 'instant' }))
      await d.window.screenshot({ path: info.outputPath(`chat-page-changed-${appearance}.png`), animations: 'disabled' })
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })

for (const appearance of ['light', 'dark'] as const)
  test(`a page can be the AI’s own design, which stays in its place and has Daylens’s numbers (${appearance})`, async ({}, info) => {
    const d = await chatting(appearance)
    try {
      await ask(d, 'Show me my days as a wall calendar')
      const card = main(d).getByRole('region', { name: 'My days' })
      await expect(card.locator('.lead')).toContainText(/^\d+h( \d+m)? over \d+ days$/)
      expect(await card.locator('.day').count()).toBeGreaterThan(14)
      await expect(card.locator('.day').first()).toHaveCSS('display', 'grid')
      await expect(main(d).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
      // Its styles reach neither the app nor past the box it was given.
      await expect(main(d).locator('.chat-composer')).toBeVisible()
      const [own, out] = await card.locator('.pg-own').evaluate((e) => [e, e.querySelector('.out')!].map((x) => JSON.stringify(x.getBoundingClientRect())))
      expect(out).toBe(own)
      const more = card.getByRole('button', { name: 'Show all of it' })
      if (await more.isVisible()) await more.click()
      await card.evaluate((e) => e.scrollIntoView({ block: 'start', behavior: 'instant' }))
      await d.window.screenshot({ path: info.outputPath(`chat-page-own-${appearance}.png`), animations: 'disabled' })
      // Only Search colours a site's bars: a page keeps its own ink.
      const ink = card.locator('.pg-bar[data-quiet] > span').first()
      await expect(ink).toBeAttached()
      expect(await ink.evaluate((e) => getComputedStyle(e.closest('.pg-plot')!).getPropertyValue('--bar'))).toBe('')

      // Saved, it is the same page.
      const saved = path.join(d.world.root, 'saved.html')
      await d.app.evaluate(({ dialog }, filePath) => void (dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as typeof dialog.showSaveDialog), saved)
      await card.getByRole('button', { name: 'Save', exact: true }).click()
      await expect.poll(() => existsSync(saved)).toBe(true)
      const alone = d.app.context().waitForEvent('page')
      await d.app.evaluate(({ BrowserWindow }, file) => void new BrowserWindow({ width: 900, height: 900, show: false }).loadFile(file), saved)
      const file = await alone
      await file.emulateMedia({ colorScheme: appearance })
      await expect(file.locator('.day').first()).toHaveCSS('display', 'grid')
      expect(await file.locator('.day').count()).toBe(await card.locator('.day').count())
      if (process.platform !== 'win32') await file.screenshot({ path: info.outputPath(`chat-page-own-alone-${appearance}.png`), fullPage: true })

      // A second design leaves the first as it was.
      await ask(d, 'Now show them as a strip')
      await expect(main(d).getByRole('region', { name: 'My strip' }).locator('.day').first()).toHaveCSS('display', 'inline-block')
      await expect(card.locator('.day').first()).toHaveCSS('display', 'grid')
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })

test('the sources are never left cut off at the composer, whatever the height of the window', async ({}, info) => {
  const d = await chatting()
  try {
    // Where the card is, and where it would be if the answer rested with its question at the top.
    const card = () =>
      main(d).locator('.chat-scroll').evaluate((view) => {
        const turn = [...view.querySelectorAll('.chat-turn')].at(-1)!
        const [v, t, c] = [view, turn, turn.querySelector('.chat-rows')!].map((e) => e.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect]
        const cut = (top: number) => top < v.bottom - 1 && top + c.height > v.bottom + 1
        return { cut: cut(c.top) || (c.top < v.top && c.bottom > v.top), before: cut(c.top - t.top + v.top + 28) }
      })
    let before = 0
    for (const [i, height] of [560, 580, 600, 620, 640, 650, 660, 680].entries()) {
      await sized(d, { width: 1000, height })
      await ask(d, `What did I do today, at length? ${i}`)
      await expect(main(d).locator('.chat-turn')).toHaveCount(i + 1)
      await expect(main(d).locator('.chat-turn').last().getByRole('button', { name: 'Retry', exact: true })).toBeAttached()
      await expect.poll(async () => (await card()).cut, { message: `cut at ${height}` }).toBe(false)
      if ((await card()).before && before++ === 0) await d.window.screenshot({ path: info.outputPath('chat-sources-whole.png'), animations: 'disabled' })
    }
    expect(before, 'heights where it would have been cut').toBeGreaterThan(1)
    // A window made shorter afterwards.
    await sized(d, { width: 1000, height: 600 })
    await expect.poll(async () => (await card()).cut, { message: 'cut once shorter' }).toBe(false)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

for (const appearance of ['light', 'dark'] as const)
  test(`Search answers how long as it is typed, and a question without leaving it (${appearance})`, async ({}, info) => {
    const d = await chatting(appearance)
    const picture = (name: string) => d.window.screenshot({ path: info.outputPath(`${name}-${appearance}.png`), animations: 'disabled' })
    try {
      await screen(d.window, 'Today')
      await openSearch(d)
      const search = d.window.getByRole('dialog', { name: 'Search' })
      const field = search.getByRole('textbox')
      const time = search.locator('.search-time')
      // Part of a name is enough: the rest is offered, and Tab takes it.
      await field.fill('time in google do')
      await expect(search.locator('.search-rest')).toHaveText('time in google docstab', { ignoreCase: true })
      await expect(time).toContainText(/Google Docsdocs\.google\.com.*\d+h.*over \d+ days/)
      await picture('search-time')
      await field.press('Tab')
      await expect(field).toHaveValue('time in Google Docs')
      await expect(search).toContainText('Spring pricing memo')
      const total = time.locator('.pg-total strong')
      const month = await total.textContent()
      await time.getByRole('button', { name: '7 days' }).click()
      await expect(total).not.toHaveText(month!)
      await expect(field).toBeFocused()
      // The first date is under its own bar, like the rest.
      const offs = await time.locator('.pg-column').first().evaluate((e) => [e, e.querySelector('.pg-date')!].map((x) => x.getBoundingClientRect()).map((r) => r.x + r.width / 2))
      expect(Math.abs(offs[0]! - offs[1]!)).toBeLessThan(1)
      // Its bars are the blue of its icon, not black, and the one pointed at says its day and time.
      const bar = time.locator('.pg-column:not(:disabled)').last()
      const [r, g, b] = await time.locator('.pg-bar > span').last().evaluate((e) => {
        const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d')!
        c.fillStyle = getComputedStyle(e).backgroundColor
        c.fillRect(0, 0, 1, 1)
        return [...c.getImageData(0, 0, 1, 1).data] as [number, number, number]
      })
      expect(b - Math.max(r, g)).toBeGreaterThan(40)
      await bar.hover()
      await expect(time.locator('.pg-tip')).toHaveText(/^\w{3} \d+ \w{3} (\d+h ?)?(\d+m)?$/)
      await picture('search-bar')

      // A browser is the sites in it, and each opens in place.
      await field.fill('time in chrome')
      await expect(time).toContainText('Google Chrome')
      await expect(search.getByRole('heading', { name: 'Sites' })).toBeVisible()
      await picture('search-browser')
      await search.getByRole('button', { name: /^Google Docs/ }).click()
      await expect(field).toHaveValue('time in Google Docs')
      await expect(time).toContainText('docs.google.com')

      // A page shows its site, not the browser it was open in.
      await field.fill('usage pricing')
      await expect(search.getByRole('button', { name: /Per-seat or usage pricing/ })).toContainText('Kestrel ·')

      // No line explains the keys.
      await expect(search.locator('.search-foot')).toHaveCount(0)
      await field.fill('What did I do today?')
      await expect(search.locator('[aria-selected="true"]')).toHaveText('Ask “What did I do today?”')
      await picture('search-question')
      await field.press('Enter')
      await expect(search.locator('.chat-answer')).toContainText('Today was mostly the spring pricing memo.')
      // The conversation fits the panel, with nothing cut off at its sides.
      const sides = await search.evaluate((e) => [e, e.querySelector('.chat-thread')!].map((x) => x.getBoundingClientRect()).map((r) => [r.left, r.right]))
      expect(sides[1]![0]!).toBeGreaterThanOrEqual(sides[0]![0]!)
      expect(sides[1]![1]!).toBeLessThanOrEqual(sides[0]![1]!)
      await expect(search.getByRole('list', { name: 'Sources' })).toBeVisible()
      await expect(field).toHaveAttribute('placeholder', 'Ask a follow-up')
      await picture('search-answer')
      await field.fill('And again: what did I do today?')
      await field.press('Enter')
      await expect(search.locator('.chat-turn')).toHaveCount(2)
      await expect(search.locator('.chat-answer')).toHaveCount(2)
      // Read here, it leaves no dot on Chat, where the whole conversation is kept.
      await expect(search.getByRole('button', { name: 'Retry' })).toBeVisible()
      await search.getByRole('button', { name: 'Open in Chat' }).click()
      await expect(search).toBeHidden()
      await expect(main(d).locator('.chat-turn')).toHaveCount(2)

      // A bar opens its day.
      await openSearch(d)
      await field.fill('time in google docs')
      // From the keyboard: Tab reaches the last bar, and Left the one before it.
      await expect(bar).toBeEnabled()
      await bar.focus()
      await d.window.keyboard.press('ArrowLeft')
      const before = search.locator('.pg-column:focus')
      await expect(search.locator('.pg-tip')).toBeVisible()
      const [, weekday, date, monthName] = /^(\w{3}) (\d+) (\w{3})/.exec((await before.getAttribute('aria-label'))!)!
      await d.window.keyboard.press('Enter')
      await expect(search).toBeHidden()
      await expect(main(d).locator('.chat-turn')).toHaveCount(0)
      await expect(main(d).getByRole('heading', { level: 1, name: new RegExp(`^${weekday}\\w*, ${date} ${monthName}`) })).toBeVisible()
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })

test('a long list of sources shows its first three, and the rest when asked', async ({}, info) => {
  const d = await chatting()
  try {
    await ask(d, 'Show everything I did today')
    await expect(main(d).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
    const rows = main(d).getByRole('list', { name: 'Sources' }).getByRole('listitem')
    await expect(rows).toHaveCount(3)
    expect(await main(d).locator('.chat-cite').evaluateAll((all) => all.filter((c) => c.getClientRects().length > 1).map((c) => c.textContent)), 'no number breaks across lines').toEqual([])
    expect(await main(d).locator('.chat-answer p').first().evaluate((p) => p.scrollWidth - p.clientWidth), 'and the row still wraps').toBe(0)
    await d.window.screenshot({ path: info.outputPath('chat-sources-folded.png'), animations: 'disabled' })
    // The first hour of this day is known only from browser history, and still says what it was.
    await expect(rows.first()).toContainText('Hacker News')
    const more = main(d).getByRole('button', { name: /^Show \d+ more$/ })
    const hidden = Number(/\d+/.exec((await more.textContent())!)![0])
    expect(hidden).toBeGreaterThan(1)
    const top = () => main(d).locator('.chat-scroll').evaluate((e) => e.scrollTop)
    // Clicking would scroll to it first.
    await more.scrollIntoViewIfNeeded()
    const before = await top()
    await more.click()
    await expect(rows).toHaveCount(3 + hidden)
    expect(await top(), 'the list opens where it is').toBe(before)
    const end = main(d).getByRole('button', { name: 'Scroll to end' })
    const [button, answers] = [(await end.boundingBox())!, (await main(d).locator('.chat-scroll').boundingBox())!]
    expect(button.y, 'the button is clear of the answer').toBeGreaterThanOrEqual(answers.y + answers.height)
    await end.click()
    await expect(rows.last()).toBeInViewport()
    await expect(end).toHaveCount(0)
    expect((await main(d).locator('.chat-scroll').boundingBox())!.height, 'nothing shifts as the button goes').toBe(answers.height)
    await main(d).getByRole('button', { name: 'Show less', exact: true }).click()
    await expect(rows).toHaveCount(3)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('No AI in Settings turns Chat off, for someone who had only chosen an AI in Chat', async ({}, info) => {
  const d = await chatting()
  try {
    await ask(d, 'What did I do today?')
    await expect(main(d).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
    await screen(d.window, 'Settings')
    await main(d).getByRole('tab', { name: 'AI', exact: true }).click()
    const off = main(d).getByRole('radio', { name: 'No AI', exact: true })
    await expect(off).not.toBeChecked()
    await off.click()
    await expect(off).toBeChecked()
    // Saved once the choices settle, and only then does Chat go quiet.
    await expect(async () => {
      await screen(d.window, 'Today')
      await screen(d.window, 'Chat')
      await bar(d).getByRole('button', { name: 'New chat', exact: true }).click()
      await expect(main(d).getByRole('heading', { name: 'AI is off in Settings' })).toBeVisible({ timeout: 2000 })
    }).toPass()
    await expect(main(d).getByLabel('Ask anything')).toHaveCount(0)
    await d.window.screenshot({ path: info.outputPath('chat-off.png'), animations: 'disabled' })
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Agents, Recent chats and New chat are in the title bar, clear of the window’s own buttons at the smallest size', async ({}, info) => {
  const d = await chatting('dark')
  try {
    await sized(d, { width: 880, height: 560 })
    for (const sidebar of ['open', 'closed']) {
      if (sidebar === 'closed') await bar(d).getByRole('button', { name: 'Hide sidebar' }).click()
      // Where the system draws its own buttons, if it draws any: the right end on Windows, the left on a Mac.
      const free = await d.window.evaluate(() => {
        const area = (navigator as unknown as { windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay
        return area?.visible ? area.getTitlebarAreaRect().toJSON() as DOMRect : { left: document.documentElement.dataset.platform === 'darwin' ? 76 : 0, right: innerWidth }
      })
      let last = free.left
      for (const name of [/sidebar$/, /^Agents/, 'Recent chats', 'New chat', 'Search']) {
        const b = (await bar(d).getByRole('button', { name }).boundingBox())!
        expect(b.x, `${name} with the sidebar ${sidebar}`).toBeGreaterThanOrEqual(last)
        expect(b.y + b.height).toBeLessThanOrEqual(44)
        last = b.x + b.width
      }
      expect(last).toBeLessThanOrEqual(free.right)
      await d.window.screenshot({ path: info.outputPath(`chat-bar-${sidebar}.png`), animations: 'disabled' })
    }
    await bar(d).getByRole('button', { name: /^Agents/ }).click()
    await bar(d).getByRole('region', { name: 'Needs you' }).getByRole('button', { name: /^Checkout tests/ }).click()
    await expect(main(d).getByRole('heading', { name: 'Checkout tests' })).toBeVisible()
    await expect(main(d).getByLabel('Ask anything')).toHaveCount(0)
    await bar(d).getByRole('button', { name: 'Back to chat' }).click()
    await expect(main(d).getByLabel('Ask anything')).toBeFocused()
    await expect(bar(d).getByRole('button', { name: 'Back to chat' })).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Recent chats opens from its icon and closes with it, Escape, a click elsewhere, tabbing out or a pick, by keyboard too', async ({}, info) => {
  const d = await chatting()
  try {
    await expect(recentButton(d)).toHaveAttribute('aria-expanded', 'false')
    await expect(recent(d)).toHaveCount(0)
    await recentButton(d).click()
    await expect(recent(d)).toHaveText('No chats yet')
    await recentButton(d).click()
    await expect(recent(d)).toHaveCount(0)
    for (const q of ['hi', 'What did I do today?', 'How long did the invoice take?']) {
      await d.window.keyboard.press('ControlOrMeta+n')
      await ask(d, q)
      await expect(main(d).getByRole('button', { name: 'Retry', exact: true })).toBeVisible()
      // One that only says hello goes by its answer as soon as that lands.
      if (q !== 'hi') continue
      await recentButton(d).click()
      await expect(recent(d).locator('.chat-row-title')).toHaveText(/^Today was mostly/)
      await recentButton(d).click()
    }
    await recentButton(d).click()
    // The open one is marked and has the keyboard.
    const rows = recent(d).locator('.chat-row-open')
    await expect(rows.locator('.chat-row-title')).toHaveText(['How long did the invoice take?', 'What did I do today?', /^Today was mostly/])
    await expect(recent(d).getByRole('heading')).toHaveText(['Today'])
    await expect(rows.first()).toHaveAttribute('aria-current', 'true')
    await expect(rows.first()).toBeFocused()
    await d.window.screenshot({ path: info.outputPath('chat-recent.png'), animations: 'disabled' })
    await main(d).click({ position: { x: 20, y: 300 } })
    await expect(recent(d)).toHaveCount(0)
    // By keyboard alone: open, move, pick; Escape gives the icon the focus back, and tabbing out closes it.
    await recentButton(d).focus()
    await d.window.keyboard.press('Enter')
    await d.window.keyboard.press('ArrowDown')
    await expect(rows.nth(1)).toBeFocused()
    await d.window.keyboard.press('Escape')
    await expect(recentButton(d)).toBeFocused()
    await d.window.keyboard.press('Enter')
    await d.window.keyboard.press('ArrowDown')
    await d.window.keyboard.press('Enter')
    await expect(recent(d)).toHaveCount(0)
    await expect(main(d).locator('.chat-question')).toHaveText('What did I do today?')
    await expect(main(d).getByLabel('Ask anything')).toBeFocused()
    await recentButton(d).focus()
    await d.window.keyboard.press('Enter')
    await expect(rows.nth(1)).toBeFocused()
    // Rename and Delete come after each chat, and show while they have the keyboard.
    for (const act of ['Rename', 'Delete']) {
      await d.window.keyboard.press('Tab')
      const button = recent(d).getByRole('button', { name: `${act} What did I do today?` })
      await expect(button).toBeFocused()
      await expect(button.locator('..')).toHaveCSS('opacity', '1')
    }
    await d.window.keyboard.press('Enter')
    await expect(recent(d).getByRole('button', { name: 'Delete', exact: true })).toBeFocused()
    await d.window.keyboard.press('Escape')
    await expect(recent(d).getByRole('button', { name: 'Delete What did I do today?' })).toBeFocused()
    await rows.nth(1).focus()
    await d.window.keyboard.press('Shift+Tab')
    await d.window.keyboard.press('Shift+Tab')
    await d.window.keyboard.press('Shift+Tab')
    await d.window.keyboard.press('Shift+Tab')
    await expect(recentButton(d)).toBeFocused()
    await expect(recent(d)).toBeVisible()
    await d.window.keyboard.press('ArrowDown')
    await expect(rows.first()).toBeFocused()
    await recentButton(d).focus()
    await d.window.keyboard.press('Shift+Tab')
    await expect(recent(d)).toHaveCount(0)
    // Search opened over the list closes it, and gives its icon the focus back.
    await recentButton(d).click()
    await openSearch(d)
    await expect(recent(d)).toHaveCount(0)
    await d.window.keyboard.press('Escape')
    await expect(d.window.getByRole('dialog', { name: 'Search' })).toBeHidden()
    await expect(recentButton(d)).toBeFocused()
    // Escape closes the list with the model list left open too.
    await main(d).locator('.chat-pick').click()
    await expect(main(d).getByRole('dialog', { name: 'Model' })).toBeVisible()
    await recentButton(d).focus()
    await d.window.keyboard.press('Enter')
    await expect(recent(d)).toBeVisible()
    await d.window.keyboard.press('Escape')
    await expect(recent(d)).toHaveCount(0)
    // Escape on a word still being composed in a name leaves the list and the name alone.
    await recentButton(d).click()
    await recent(d).getByRole('button', { name: 'Rename What did I do today?' }).click()
    const name = recent(d).getByRole('textbox', { name: 'Chat name' })
    await name.evaluate((e) => e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })))
    await expect(name).toBeFocused()
    await d.window.keyboard.press('Escape')
    await expect(name).toHaveCount(0)
    await recentButton(d).click()
    await expect(recent(d)).toHaveCount(0)
    // One list at a time, and a new chat closes it.
    await recentButton(d).click()
    await bar(d).getByRole('button', { name: /^Agents/ }).click()
    await expect(recent(d)).toHaveCount(0)
    await expect(bar(d).getByRole('region', { name: /^Agents/ })).toBeVisible()
    await d.window.keyboard.press('ControlOrMeta+n')
    await expect(bar(d).getByRole('region')).toHaveCount(0)
    await expect(main(d).getByLabel('Ask anything')).toBeFocused()
    // The title bar drags the window except while a list is open, when a press there closes it.
    const drags = () => d.window.evaluate(() => getComputedStyle(document.querySelector('.topbar')!).getPropertyValue('-webkit-app-region'))
    expect(await drags()).toBe('drag')
    await recentButton(d).click()
    expect(await drags()).toBe('no-drag')
    // Deleting goes on to the chat beside it, with the list still open.
    await recent(d).getByRole('button', { name: 'Delete How long did the invoice take?' }).click()
    await d.window.keyboard.press('Enter')
    await expect(rows).toHaveCount(2)
    await expect(rows.first()).toBeFocused()
    // With motion reduced it fades and doesn't grow.
    await d.window.keyboard.press('Escape')
    const grows = () => recent(d).evaluate((e) => getComputedStyle(e).animationName)
    await recentButton(d).click()
    expect(await grows()).toBe('chat-pop')
    await recentButton(d).click()
    await d.window.emulateMedia({ reducedMotion: 'reduce' })
    await recentButton(d).click()
    expect(await grows()).toBe('fade')
    // With the last chat deleted the keyboard is on the icon, and tabbing on closes the list.
    for (const left of [1, 0]) {
      await rows.first().focus()
      await d.window.keyboard.press('Tab')
      await d.window.keyboard.press('Tab')
      await d.window.keyboard.press('Enter')
      await d.window.keyboard.press('Enter')
      await expect(rows).toHaveCount(left)
    }
    await expect(recent(d)).toHaveText('No chats yet')
    await expect(recentButton(d)).toBeFocused()
    await d.window.keyboard.press('Tab')
    await expect(recent(d)).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

for (const appearance of ['light', 'dark'] as const)
  test(`the question, the box and the conversation are on the page’s middle line at every width, whichever list is open (${appearance})`, async ({}, info) => {
    const d = await chatting(appearance)
    const gaps: Record<string, { left: number; right: number }> = {}
    // Left and right of everything that stands in the middle, against the page beside the sidebar.
    const measure = (where: string, parts: string[]) =>
      d.window.evaluate((parts) => {
        const page = document.querySelector('.chat')!.getBoundingClientRect()
        return parts.map((p) => {
          const r = document.querySelector(p)!.getBoundingClientRect()
          return { part: p, left: r.left - page.left, right: page.right - r.right }
        })
      }, parts).then((all) => {
        for (const { part, left, right } of all) {
          gaps[`${where} ${part}`] = { left, right }
          expect(Math.abs(left - right), `${where}: ${part} has ${left} on its left and ${right} on its right`).toBeLessThanOrEqual(1)
        }
        return all
      })
    const eachWay = async (state: string, parts: string[]) => {
      for (const [size, width, height] of [['narrow', 880, 560], ['normal', 1200, 640], ['wide', 1680, 680]] as const) {
        await sized(d, { width, height })
        for (const sidebar of ['open', 'folded']) {
          if (sidebar === 'folded') await bar(d).getByRole('button', { name: 'Hide sidebar' }).click()
          await expect.poll(() => d.window.evaluate(() => document.querySelector('.sidebar')!.getAnimations({ subtree: true }).length)).toBe(0)
          const where = `${state}, ${size}, sidebar ${sidebar}`
          const closed = await measure(`${where}, closed`, parts)
          if (sidebar === 'open') await d.window.screenshot({ path: info.outputPath(`${state}-${size}-closed-${appearance}.png`), animations: 'disabled' })
          for (const name of ['Recent chats', 'Agents']) {
            const button = bar(d).getByRole('button', { name: new RegExp(`^${name}`) })
            await button.click()
            await expect(bar(d).getByRole('region', { name: new RegExp(`^${name}`) })).toBeVisible()
            expect(await measure(`${where}, ${name} open`, parts), 'nothing moves for a list').toEqual(closed)
            if (sidebar === 'open') await d.window.screenshot({ path: info.outputPath(`${state}-${size}-${name === 'Agents' ? 'agents' : 'recent'}-${appearance}.png`), animations: 'disabled' })
            await button.click()
          }
          if (sidebar === 'folded') await bar(d).getByRole('button', { name: 'Show sidebar' }).click()
        }
      }
    }
    try {
      await eachWay('empty', ['.chat-hello', '.chat-composer'])
      for (const q of ['hi', 'What did I do today?', 'And again: what did I do today?', 'Once more: what did I do today?']) {
        await ask(d, q)
        await expect(main(d).locator('.chat-turn').last().getByRole('button', { name: 'Retry' })).toBeVisible()
      }
      const talk = ['.chat-thread', '.chat-composer-slot', '.chat-composer']
      await eachWay('open', talk)
      // The same where scrollbars take up room, as on Windows and on a Mac with a mouse.
      await d.window.addStyleTag({ content: '.chat-scroll::-webkit-scrollbar { width: 15px }' })
      expect(await d.window.evaluate(() => { const s = document.querySelector<HTMLElement>('.chat-scroll')!; return s.offsetWidth - s.clientWidth })).toBeGreaterThan(0)
      await eachWay('scrollbar', talk)
      for (const [where, { left }] of Object.entries(gaps)) if (where.endsWith('.chat-thread')) expect(Math.abs(left - gaps[where.replace('.chat-thread', '.chat-composer-slot')]!.left), `${where} is as wide as the box`).toBeLessThanOrEqual(1)
      // The title bar: every button on one line, evenly spaced, with its icon and count in the middle.
      const buttons = await d.window.locator('.topbar-slot .icon-btn, .topbar > .icon-btn').evaluateAll((all) => all.map((b) => {
        const [r, i] = [b.getBoundingClientRect(), b.querySelector('svg')!.getBoundingClientRect()]
        return { left: r.left, right: r.right, middle: (r.top + r.bottom) / 2, off: [(i.left + i.right - r.left - r.right) / 2, (i.top + i.bottom - r.top - r.bottom) / 2] }
      }))
      expect(buttons).toHaveLength(4)
      expect(new Set(buttons.map((b) => b.middle)).size).toBe(1)
      expect(new Set(buttons.slice(1).map((b, i) => b.left - buttons[i]!.right))).toEqual(new Set([8]))
      for (const b of buttons) expect(b.off).toEqual([0, 0])
      const digit = await bar(d).locator('.chat-count').evaluate((c) => {
        const text = document.createRange()
        text.selectNodeContents(c)
        const [t, r] = [text.getBoundingClientRect(), c.getBoundingClientRect()]
        return Math.max(Math.abs(t.left + t.right - r.left - r.right), Math.abs(t.top + t.bottom - r.top - r.bottom)) / 2
      })
      expect(digit).toBeLessThanOrEqual(1)
      writeFileSync(info.outputPath(`gaps-${appearance}.json`), JSON.stringify(gaps, null, 1))
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  })

test('Agents lists the sessions that need the person first, with their commits and a pickup note', async ({}, info) => {
  const d = await launch()
  try {
    await sized(d, { width: 1000, height: 640 })
    await screen(d.window, 'Chat')
    const agents = bar(d).getByRole('button', { name: 'Agents, 3 waiting on you', exact: true })
    await expect(agents).toHaveText('3')
    // Said once: the sidebar's own count is for the other screens.
    const place = d.window.getByRole('navigation').getByRole('button', { name: /^Chat/ })
    await expect(place).toHaveAccessibleName('Chat')
    await expect(place.locator('.nav-badge, .nav-dot')).toHaveCount(0)
    await screen(d.window, 'Today')
    await expect(place).toHaveAccessibleName('Chat, 3 waiting on you')
    await screen(d.window, 'Chat')
    await agents.click()
    await expect(bar(d).getByRole('region', { name: 'Needs you' }).getByRole('button')).toHaveText([/^Usage meter roundingLimit resets at 6:40 PM$/, /^Pricing tiers copyWaiting since 5:22 PM$/, /^Checkout testsQuiet since 4:45 PM$/])
    await expect(bar(d).getByRole('region', { name: 'Working' }).getByRole('button')).toHaveText([/^Annual discountActive now$/])
    await expect(bar(d).getByRole('region', { name: 'Finished' }).getByRole('button')).toHaveText([/^Larkspur webFinished at 11:50 AM$/])
    await d.window.screenshot({ path: info.outputPath('chat-agents-list.png'), animations: 'disabled' })
    await d.window.keyboard.press('Enter')
    await expect(main(d).getByRole('heading', { level: 1 })).toHaveText('Usage meter rounding')
    await expect(main(d).getByRole('list', { name: 'Commits' }).getByRole('listitem')).toHaveText([/^Test rounding at each tier boundary3 PM$/, /^Round usage meter totals to the cent2:20 PM$/])
    await d.window.screenshot({ path: info.outputPath('chat-agents.png'), animations: 'disabled' })
    await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.focus())
    await main(d).getByRole('button', { name: 'Copy pickup note' }).click()
    // Windows keeps text on the clipboard with CRLF line ends.
    await expect.poll(async () => (await d.app.evaluate(({ clipboard }) => clipboard.readText())).replaceAll('\r\n', '\n')).toMatch(/^Claude Code session 0b6f2c1e[\s\S]*\nCommits made during the session:\n- Test rounding[\s\S]*\nclaude --resume 0b6f2c1e-4a7d-4e59-9c3a-5d18e7f0a241$/)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
