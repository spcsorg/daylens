// What stays on the person's computer: time matched to no client, a session they keep private, and today's web work.
import { expect, test } from '@playwright/test'
import { answers, firmOf } from './firm.ts'
import { close, launch, sized, takeErrors, type Daylens } from './daylens.ts'
import { attach, fakeServices, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

async function start() {
  const d = await launch({ world: 'bakery' }, returning({ sawFirm: true }))
  const service = await fakeServices(d)
  await service.evaluate((s, firm) => void (s.firm = firm), { firm: firmOf('employee'), answers })
  await sized(d, { width: 1280, height: 680 })
  await signIn(d)
  await expect(d.window.locator('.session').first()).toBeVisible()
  await expect.poll(() => service.evaluate((s) => s.accepted.length)).toBeGreaterThan(0)
  return { d, service }
}

const place = (d: Daylens, name: string) => d.window.getByRole('navigation').getByRole('button', { name: new RegExp(`^${name}`) })

test('a session kept private is taken back from the firm, and Undo gives it again', async () => {
  const { d, service } = await start()
  try {
    const sent = () => service.evaluate((s) => s.accepted.flatMap((p) => p.blocks))
    expect((await sent()).every((b) => b.clientId === 'cafe'), 'only time matched to a client is sent').toBe(true)
    const sessions = d.window.locator('.session')
    const card = d.window.getByRole('dialog')
    const keep = card.getByRole('button', { name: 'Keep private' })
    for (let i = 0; i < await sessions.count(); i++) {
      await sessions.nth(i).click()
      await expect(card.locator('.session-shared')).toBeVisible()
      if (await keep.count()) break
      await d.window.keyboard.press('Escape')
      await expect(card).toHaveCount(0)
    }
    await expect(card.getByText(/^Example Firm gets this (tomorrow )?as Corner Café$/)).toBeVisible()
    await attach(d, 'session-shared')
    await keep.click()
    await expect(card.getByText('Kept private from Example Firm')).toBeVisible()
    await attach(d, 'session-private')
    await expect.poll(async () => (await sent()).some((b) => b.deleted)).toBe(true)
    await card.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(keep).toBeVisible()
    await expect.poll(async () => { const all = await sent(); const last = all.at(-1); return !!last && !last.deleted && last.revision >= 3 }).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('My timesheet shows what stayed, and adds it as firm work or to a project', async () => {
  const { d, service } = await start()
  try {
    await place(d, 'My timesheet').click()
    const main = d.window.getByRole('main')
    const tuesday = main.getByRole('region', { name: 'Tuesday 4 March' })
    await expect(tuesday.getByText(/without a client, kept on this computer$/)).toBeVisible()
    for (const colorScheme of ['light', 'dark'] as const) {
      await d.window.emulateMedia({ colorScheme })
      await attach(d, `my-timesheet-stayed-${colorScheme}`)
    }
    // The café's own page, open in Chrome this afternoon.
    const chrome = () => service.evaluate((s) => s.accepted.flatMap((p) => p.blocks).some((b) => b.app === 'Google Chrome' && !b.deleted && b.endMs > Date.UTC(2031, 2, 4, 12)))
    const web = tuesday.getByText('10m of web work goes to Example Firm tomorrow')
    await expect(web).toBeVisible()
    expect(await chrome()).toBe(false)
    await tuesday.getByRole('button', { name: 'Send now' }).click()
    await expect(web).toHaveCount(0)
    await expect.poll(chrome).toBe(true)
    const before = await tuesday.getByRole('spinbutton').count()
    await tuesday.getByRole('button', { name: 'Add as Training' }).click()
    await expect(tuesday.getByRole('spinbutton')).toHaveCount(before + 1)
    await expect(tuesday.getByRole('button', { name: /^Project for entry/ }).last()).toHaveText('Example Firm · Training')
    await expect(tuesday.getByText(/without a client, kept on this computer$/)).toHaveCount(0)
    await attach(d, 'my-timesheet-firm-work')
    await main.getByRole('button', { name: 'Send for approval' }).click()
    await expect(main.getByText('Waiting for approval')).toBeVisible()
    const [change] = await service.evaluate((s) => s.changes) as { body: { lines: object[] } }[]
    expect(change!.body.lines.every((l) => Object.keys(l).sort().join() === 'date,description,hours,projectId'), 'no app name goes with it').toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
