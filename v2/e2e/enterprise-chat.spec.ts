// Chat in a firm's Daylens: ready as soon as someone signs in, answered through the firm's server, with the lookups made
// on this computer. The stand-in server gives the AI's side; nothing reaches a real one.
import { expect, test } from '@playwright/test'
import { aiStream } from '../tests/support/aiStream.ts'
import { answers, firmOf } from './firm.ts'
import { close, launch, sized, takeErrors, type Daylens } from './daylens.ts'
import { attach, fakeServices, member, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

async function start(chat: boolean) {
  const d = await launch({}, returning({ sawFirm: true }))
  const service = await fakeServices(d)
  await service.evaluate((s, firm) => void (s.firm = firm), { firm: { ...firmOf('employee'), chat }, answers })
  await sized(d, { width: 1280, height: 680 })
  await signIn(d)
  await expect(d.window.locator('.session').first()).toBeVisible()
  return { d, service }
}

const place = (d: Daylens, name: RegExp) => d.window.getByRole('navigation').getByRole('button', { name })
const ask = async (d: Daylens, question: string) => {
  await d.window.getByRole('textbox', { name: 'Ask anything' }).fill(question)
  await d.window.keyboard.press('Enter')
}

test('Chat answers with no key and nothing to choose, and says when the month’s Chat is used up', async () => {
  const { d, service } = await start(true)
  try {
    await service.evaluate((s, chat) => void (s.chat = chat), [
      aiStream([{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 't1', name: 'get_apps', input: { from: '2026-01-01', to: '2026-01-02' } }]),
      aiStream([{ type: 'text', text: 'You spent most of today on the pricing memo, with two calls in the afternoon.' }]),
    ])
    await place(d, /^Chat/).click()
    await expect(d.window.getByRole('heading', { name: 'What do you want to know?' })).toBeVisible()
    await expect(d.window.getByRole('button', { name: /model|Claude|Codex/i })).toHaveCount(0)
    await attach(d, 'chat-new')
    await ask(d, 'What did I work on today?')
    const main = d.window.getByRole('main')
    await expect(main.locator('.chat-answer')).toHaveText('You spent most of today on the pricing memo, with two calls in the afternoon.')
    await expect(main.getByText(/^Daylens · /)).toBeVisible()
    for (const colorScheme of ['light', 'dark'] as const) {
      await d.window.emulateMedia({ colorScheme })
      await attach(d, 'chat-answer-' + colorScheme)
    }
    const asked = await service.evaluate((s) => s.asked) as { system: string; messages: { role: string }[]; tools: { name: string }[] }[]
    expect(asked.map((a) => a.messages.map((m) => m.role))).toEqual([['user'], ['user', 'assistant', 'user']])
    expect(asked[0]!.tools.map((t) => t.name)).not.toContain('read_session')
    expect(JSON.stringify(asked)).not.toContain(member.email)

    // Midnight on 1 January in Phoenix, where the test's computer is.
    const resets = Date.UTC(2031, 0, 1, 7)
    await service.evaluate((s, resets_ms) => void (s.chat = [{ status: 402, body: { error: 'cap', scope: 'person', resets_ms } }]), resets)
    await ask(d, 'And yesterday?')
    await expect(main.getByRole('alert')).toContainText('This month’s Chat is used up. It starts again on 1 January')
    await attach(d, 'chat-cap')

    // What was sent shows on the Account page, and there is no AI of the person's own to set up.
    await place(d, /, account$/).click()
    await d.window.getByRole('menuitem', { name: 'What Example Firm sees' }).click()
    await expect(d.window.getByRole('tab', { name: 'AI', exact: true })).toHaveCount(0)
    await main.getByText('Sent to AI').click()
    await expect(main.getByText('Claude, through your firm’s Daylens').first()).toBeVisible()
    expect(await service.evaluate((s) => s.opened)).toEqual([])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('with Chat off for the firm, nothing offers it', async () => {
  const { d, service } = await start(false)
  try {
    await expect(place(d, /^My timesheet/)).toBeVisible()
    await expect(place(d, /^Chat/)).toHaveCount(0)
    await d.window.locator('.session').first().click()
    await expect(d.window.getByRole('dialog')).toBeVisible()
    await expect(d.window.getByRole('dialog').getByRole('button', { name: /^Ask/ })).toHaveCount(0)
    await d.window.keyboard.press('Escape')
    expect(await service.evaluate((s) => s.asked)).toEqual([])
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
