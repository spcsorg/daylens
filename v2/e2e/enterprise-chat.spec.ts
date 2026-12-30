// Chat in a firm's Daylens, answered by the AI the firm picked, on the person's own sign-in, or else through the firm's
// server. The lookups are made on this computer. Stand-ins give the AI's side; nothing reaches a real one.
import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { aiStream } from '../tests/support/aiStream.ts'
import type { ActionResult } from '../app/shared/types.ts'
import { fakeClaude } from './fakeClaude.ts'
import { answers, firmOf } from './firm.ts'
import { close, launch, sized, takeErrors, type Daylens } from './daylens.ts'
import { attach, fakeServices, member, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

async function start(chat: boolean, ai: 'claude' | null = null, claudeFirst = false) {
  const d = await launch({}, (world) => {
    returning({ sawFirm: true })(world)
    if (ai) {
      fakeClaude(world, { signedIn: false })
      // The test switches to an absent Codex. Keep the host's CLI out of the fixture.
      for (const key of ['PATH', 'Path']) {
        if (world.env[key]) world.env[key] = world.env[key].split(path.delimiter)
          .filter(dir => !['codex', 'codex.exe', 'codex.cmd'].some(name => existsSync(path.join(dir, name)))).join(path.delimiter)
      }
    }
  })
  const service = await fakeServices(d)
  await service.evaluate((s, firm) => void (s.firm = firm), { firm: { ...firmOf('employee'), chat, ai, claudeFirst }, answers })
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
    await expect(d.window.getByText(/Anthropic receives/)).toBeVisible({ timeout: 1500 })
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
    await place(d, /^Chat/).click()
    const sent = await service.evaluate((s) => s.asked.length)
    await service.evaluate((s) => void (s.firm!.firm.chat = false))
    await ask(d, 'What did I do last week?')
    await expect(main.getByText('Your firm has turned off Chat.')).toBeVisible()
    expect(await service.evaluate((s) => s.asked)).toHaveLength(sent)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('Chat uses the AI the firm picked, once the person signs in to it, and follows when the firm picks another', async () => {
  const { d, service } = await start(true, 'claude')
  const p = d.window
  const main = p.getByRole('main')
  const act = (action: object) => p.evaluate((a) => (window as unknown as { daylens: { action(input: object): Promise<ActionResult> } }).daylens.action(a), action)
  try {
    await place(d, /^Chat/).click()
    await expect(p.getByRole('heading', { name: 'Sign in to Claude Code to use Chat' })).toBeVisible()
    await attach(d, 'chat-sign-in')
    for (const action of [{ a: 'ai_login', provider: 'codex' }, { a: 'ai_providers' }, { a: 'ai_key_save', key: 'invented' }]) expect(await act(action)).toMatchObject({ ok: false, error: 'denied' })

    await main.getByRole('button', { name: 'Sign in to Claude Code' }).click()
    await expect(p.getByText('Signed in as dana@example.com · Max plan')).toBeVisible()
    await expect(p.getByRole('heading', { name: 'What do you want to know?' })).toBeVisible()
    await p.locator('.chat-pick').click()
    await expect(p.getByRole('dialog', { name: 'Model' }).getByRole('radio', { name: 'Haiku 5.5' })).toBeVisible()
    await expect(p.getByRole('dialog', { name: 'Model' }).getByRole('radio', { name: 'Codex' })).toHaveCount(0)
    await p.keyboard.press('Escape')
    await ask(d, 'What did I work on today?')
    await expect(main.locator('.chat-answer')).toContainText('Today was mostly the spring pricing memo.')
    await attach(d, 'chat-own-answer')

    await place(d, /, account$/).click()
    await p.getByRole('menuitem', { name: 'What Example Firm sees' }).click()
    await expect(main.getByText('dana@example.com · Max plan')).toBeVisible()
    await attach(d, 'chat-account')

    await service.evaluate((s) => void (s.firm!.firm.ai = 'codex'))
    await p.reload()
    await place(d, /^Chat/).click()
    await expect(p.getByRole('heading', { name: 'Chat needs Codex on this computer' })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Install Codex' })).toBeVisible()
    expect(await act({ a: 'ai_login', provider: 'claude' })).toMatchObject({ ok: false, error: 'denied' })

    // The firm's own server is asked nothing, though it could answer.
    expect(await service.evaluate((s) => s.asked)).toEqual([])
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

test('Claude Code first asks before using firm Claude and keeps the conversations separate', async () => {
  const { d, service } = await start(true, 'claude', true)
  const p = d.window
  const main = p.getByRole('main')
  const firm = main.getByRole('button', { name: 'Use firm Claude' })
  try {
    await service.evaluate((s, chat) => void (s.chat = chat), [aiStream([{ type: 'text', text: 'You spent most of today on the pricing memo.' }])])
    await place(d, /^Chat/).click()
    await expect(firm).toBeVisible()
    await expect(main.getByText(/Monthly limits apply/)).toBeVisible()
    await expect(main.getByRole('textbox', { name: 'Ask anything' })).toHaveCount(0)
    for (const colorScheme of ['light', 'dark'] as const) {
      await p.emulateMedia({ colorScheme })
      await attach(d, 'claude-choice-' + colorScheme)
    }
    await firm.click()
    await expect(main.getByText(/Anthropic receives/)).toBeVisible()
    expect(await service.evaluate((s) => s.asked)).toEqual([])
    await ask(d, 'What did I work on today?')
    await expect(main.locator('.chat-answer')).toHaveText('You spent most of today on the pricing memo.')
    expect(await service.evaluate((s) => s.asked)).toMatchObject([{ model: 'claude-first' }])
    await place(d, /, account$/).click()
    await p.getByRole('menuitem', { name: 'What Example Firm sees' }).click()
    await main.getByRole('button', { name: 'Sign in to Claude Code' }).click()
    await expect(main.getByText('dana@example.com · Max plan')).toBeVisible()
    await place(d, /^Chat/).click()
    await expect(main.getByRole('button', { name: 'Retry' })).toHaveCount(0)
    await expect(main.getByRole('button', { name: 'Start a new chat' })).toBeVisible()
    await expect(p.getByText('Signed in as dana@example.com · Max plan')).toBeHidden()
    await attach(d, 'claude-account-changed')
    await main.getByRole('button', { name: 'Start a new chat' }).click()
    await expect(firm).toHaveCount(0)
    await ask(d, 'What did I work on today?')
    await expect(main.locator('.chat-answer')).toContainText('Today was mostly the spring pricing memo.')
    expect(await service.evaluate((s) => s.asked)).toHaveLength(1)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
