import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { close, launch, open, openSearch, screen, shows, sized, takeErrors, type Daylens } from './daylens.ts'
import { answers, firmOf } from './firm.ts'
import { attach, fakeServices, returning, signedIn, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

const offline = fileURLToPath(new URL('./saved-sign-in.ts', import.meta.url))
const size = { width: 1120, height: 680 }

async function find(d: Daylens, query: string, title: string, picture: string) {
  await openSearch(d)
  const search = d.window.getByRole('dialog', { name: 'Search' })
  await search.getByRole('textbox').fill(query)
  const result = search.locator('.search-result').filter({ hasText: '· ' + title }).first()
  await expect(result).toBeVisible()
  await expect(search.locator('.search-results')).not.toHaveClass(/stale/)
  await attach(d, picture)
  await result.click()
  await expect(search).toBeHidden()
  const card = d.window.locator('.session-card')
  await expect(card).toContainText(title)
  return card
}

test('a signed-in employee finds and edits past work offline and finds the saved summary after quitting', async () => {
  const d = await launch({}, (world) => {
    signedIn()(world)
    world.env.DAYLENS_TEST_SERVER = 'offline'
  }, [offline])
  let again: Daylens | undefined
  try {
    await sized(d, size)
    await expect(d.window.locator('.session').first()).toBeVisible()
    await attach(d, 'today')
    const card = await find(d, 'annual plan discount', 'Annual plan discount', 'past-work')
    await shows(card, ['checked it against the Q2 budget', 'Pricing research'])
    await attach(d, 'session')
    await card.getByRole('button', { name: 'Edit', exact: true }).click()
    const title = 'Reviewed renewal terms'
    const note = 'Compared the proposed volume rebate with the budget.'
    await card.getByLabel('What were you doing?').fill(title)
    await card.getByLabel('Anything to add?').fill(note)
    await attach(d, 'edit')
    await card.getByRole('button', { name: 'Save', exact: true }).click()
    await shows(card, [title, note, 'Undo edit'])
    await attach(d, 'updated')
    await d.window.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    await expect(d.window.locator('.session', { hasText: title })).toBeVisible()
    await attach(d, 'past-day')
    expect(takeErrors(d)).toEqual([])
    await d.app.close()
    again = await open(d.world, [offline])
    await sized(again, size)
    await screen(again.window, 'Apps')
    await expect(again.window.locator('.apps-total')).toBeVisible()
    await attach(again, 'apps')
    const reopened = await find(again, 'volume rebate', title, 'summary-after-restart')
    await shows(reopened, [title, note])
    await attach(again, 'reopened')
    // Hold the outgoing animation while a quick click changes the calendar scope.
    const closing = await reopened.evaluateHandle(async (card) => {
      await Promise.allSettled(card.getAnimations().map((move) => move.finished))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      const moves = card.parentElement!.getAnimations({ subtree: true })
      moves.forEach((move) => move.pause())
      return moves
    })
    expect(await closing.evaluate((moves) => moves.length)).toBeGreaterThan(0)
    await again.window.getByRole('button', { name: 'Month', exact: true }).click()
    await expect(reopened).toHaveCount(0)
    await closing.evaluate(async (moves) => {
      moves.forEach((move) => move.finish())
      await Promise.allSettled(moves.map((move) => move.finished))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })
    await expect(again.window.getByRole('main').getByRole('heading', { level: 1 })).toHaveText('March 2031')
    await attach(again, 'month-after-search')
    expect(takeErrors(again)).toEqual([])
  } finally {
    await close(again ?? d)
  }
})

const timesheet = (d: Daylens) => d.window.getByRole('navigation').getByRole('button', { name: /^My timesheet/ })
const tuesday = (d: Daylens) => d.window.getByRole('region', { name: 'Tuesday 4 March' })
const employee = async (d: Daylens, version = 0) => {
  const service = await fakeServices(d)
  const week = { ...answers['my-week'], version }
  await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers: { 'my-week': week } })
  await sized(d, size)
  await signIn(d)
  await timesheet(d).click()
  return service
}

test('an offline week keeps the last edit after quitting and waits for the employee to send it', async () => {
  let d = await launch({}, returning({ sawFirm: true }))
  try {
    const service = await employee(d)
    const description = 'Checked the revised deposit schedule.'
    await tuesday(d).getByRole('spinbutton').fill('6.5')
    await service.evaluate(s => void (s.offline = true))
    await d.window.getByRole('button', { name: 'Send for approval' }).click()
    await expect(d.window.getByRole('button', { name: 'Check status' })).toBeVisible()
    await tuesday(d).getByRole('textbox').fill(description)
    await expect(d.window.getByText('Changes kept on this computer')).toBeVisible()
    await expect(d.window.getByRole('button', { name: 'Send for approval' })).toBeDisabled()
    expect(await service.evaluate(s => s.changes)).toEqual([])
    const toast = d.window.locator('.toast')
    await expect(toast).toContainText('Couldn’t confirm whether your week was sent')
    const message = await toast.boundingBox()
    const controls = await d.window.locator('.firm-foot').boundingBox()
    expect(message!.y + message!.height).toBeLessThan(controls!.y)
    await attach(d, 'week-offline')
    expect(takeErrors(d)).toEqual([])
    await d.app.close()
    d.world.env.DAYLENS_TEST_SERVER = 'offline'
    d = await open(d.world, [offline])
    await sized(d, size)
    await timesheet(d).click()
    await expect(d.window.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(d.window.getByText('Your draft is on this computer.', { exact: false })).toBeVisible()
    await expect(d.window.getByRole('main')).not.toContainText(description)
    await attach(d, 'offline-restart')
    await d.window.getByRole('button', { name: 'Previous week' }).click()
    await expect(d.window.getByText('Couldn’t load your timesheet.')).toBeVisible()
    await expect(d.window.getByText('Your draft is on this computer.', { exact: false })).toHaveCount(0)
    expect(takeErrors(d)).toEqual([])
    await d.app.close()
    d = await open(d.world)
    const online = await employee(d, 2)
    await sized(d, { width: 900, height: 640 })
    await expect(tuesday(d).getByRole('spinbutton')).toHaveValue('6.5')
    await expect(tuesday(d).getByRole('textbox')).toHaveValue(description)
    const useEdits = d.window.getByRole('button', { name: 'Use my edits for the updated week' })
    await expect(useEdits).toBeVisible()
    await expect(d.window.getByRole('button', { name: 'Send for approval' })).toBeDisabled()
    const lines = await d.window.locator('.firm-foot [role="status"]').evaluate(status => {
      const text = document.createRange()
      text.selectNodeContents(status.lastChild!)
      return text.getClientRects().length
    })
    expect(lines, 'Not saved yet stays on one line beside or below the conflict action').toBe(1)
    await attach(d, 'week-updated-elsewhere')
    await useEdits.click()
    await expect(d.window.getByRole('button', { name: 'Send for approval' })).toBeEnabled()
    await attach(d, 'draft-restored')
    expect(await online.evaluate(s => s.changes)).toEqual([])
    await d.window.getByRole('button', { name: 'Send for approval' }).click()
    await expect(d.window.getByText('Waiting for approval')).toBeVisible()
    await attach(d, 'sent-once')
    expect(await online.evaluate(s => s.changes)).toMatchObject([{
      change: 'my-week', body: { version: 2, submit: true, lines: expect.arrayContaining([expect.objectContaining({ hours: 6.5, description })]) },
    }])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
