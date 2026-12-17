// Settings › AI: choosing Claude, ChatGPT, an Anthropic key or no AI, with what each needs and the fix for it. The
// shell's AI actions are stubbed so no real command, sign-in or key is touched.
import { test, expect } from '@playwright/test'
import { close, launch, screen, sized, takeErrors, type Daylens } from './daylens.ts'
import type { AiProviders } from '../app/shared/ai.ts'

// What the stub answers: `hold` keeps a sign-in open until it's cancelled, `slow` delays the next check, `failChecks`
// makes checks fail, and `refuse` refuses that action.
type Stub = { providers: AiProviders; actions: { a: string; provider?: string; url?: string }[]; refuse: string | null; hold: boolean; slow: number; failChecks: boolean }

type Shown = Omit<AiProviders, 'keyError' | 'signingIn'> & Partial<AiProviders>

async function stub(d: Daylens, providers: AiProviders): Promise<void> {
  await d.app.evaluate(({ ipcMain }, providers) => {
    const s = { providers, actions: [], refuse: null, hold: false, slow: 0, failChecks: false } as Stub
    let signingIn: ((r: unknown) => void) | null = null
    Object.assign(globalThis, { ai: s })
    ipcMain.removeHandler('action')
    ipcMain.handle('action', async (_event, action) => {
      s.actions.push(action)
      const p = s.providers
      if (action.a === 'ai_providers') {
        const answer = structuredClone(p)
        const wait = s.slow
        s.slow = 0
        if (wait) await new Promise((r) => setTimeout(r, wait))
        return s.failChecks ? { ok: false, error: 'Try again.' } : { ok: true, result: answer }
      }
      if (s.refuse === action.a) return { ok: false, error: 'Couldn’t save this choice.' }
      if (action.a === 'ai_login' && s.hold) return (p.signingIn = [action.provider], new Promise((resolve) => (signingIn = resolve)))
      if (action.a === 'ai_login_cancel') return (p.signingIn = [], signingIn?.({ ok: false, error: 'Claude Code sign-in was cancelled.' }), { ok: true })
      if (action.a === 'ai_login') {
        p[action.provider as 'claude' | 'codex'] = { installed: true, signedIn: true, plan: 'max' }
        if (p.selected === action.provider) (p.active = action.provider, p.problem = null)
        return { ok: true }
      }
      if (action.a === 'ai_select') return (p.selected = action.provider, p.active = action.provider, { ok: true })
      if (action.a === 'ai_key_save') return (p.saved = true, { ok: true })
      return { ok: true }
    })
  }, providers)
}

const set = (d: Daylens, change: Partial<Stub>) => d.app.evaluate((_, change) => Object.assign((globalThis as unknown as { ai: Stub }).ai, change), change)
const seen = (d: Daylens) => d.app.evaluate(() => (globalThis as unknown as { ai: Stub }).ai.actions.filter((a) => a.a !== 'ai_providers'))
const checks = (d: Daylens) => d.app.evaluate(() => (globalThis as unknown as { ai: Stub }).ai.actions.filter((a) => a.a === 'ai_providers').length)
const focused = (d: Daylens) => d.window.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName.toLowerCase())

async function aiTab(d: Daylens, providers: Shown) {
  await sized(d)
  await stub(d, { keyError: null, signingIn: [], ...providers })
  await screen(d.window, 'Settings')
  return openAi(d)
}

async function openAi(d: Daylens) {
  await d.window.getByRole('tab', { name: 'AI', exact: true }).click()
  const ai = d.window.getByRole('radiogroup', { name: 'AI for summaries and Ask' })
  await expect(ai.getByRole('radio')).toHaveCount(4)
  return ai
}

const signedOut = { installed: true, signedIn: false, plan: null }
const missing = { installed: false, signedIn: false, plan: null }
const ok = { installed: true, signedIn: true, plan: 'plus' }
const radio = (ai: ReturnType<Daylens['window']['getByRole']>, name: string) => ai.getByRole('radio', { name, exact: true })

test('a chosen subscription that is signed out says nothing is sent, and Sign in runs its own login', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: signedOut, codex: missing, selected: 'claude', active: 'none', saved: false, problem: 'signed_out' })
    await expect(radio(ai, 'Claude')).toBeChecked()
    await expect(radio(ai, 'Claude')).toHaveAccessibleDescription('Signed out of Claude Code. Nothing is sent until you sign in.')
    await ai.getByRole('button', { name: 'Sign in to Claude Code' }).click()
    await expect(ai).toContainText('Your Claude subscription · Max plan')
    await expect(ai.getByRole('status')).toHaveText('Signed in to Claude Code.')
    expect(await seen(d)).toEqual([{ a: 'ai_login', provider: 'claude' }])
    expect(await focused(d)).not.toBe('body')
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})

test('a chosen subscription the command calls signed in but that is not in use still says nothing is sent', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: ok, codex: missing, selected: 'claude', active: 'none', saved: false, problem: 'signed_out' })
    await expect(radio(ai, 'Claude')).toHaveAccessibleDescription('Signed out of Claude Code. Nothing is sent until you sign in.')
    await expect(ai.getByRole('button', { name: 'Sign in to Claude Code' })).toBeVisible()
  } finally {
    await close(d)
  }
})

test('signing in says to finish in the browser and can be cancelled, with focus kept', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: signedOut, codex: signedOut, selected: 'none', active: 'none', saved: false, problem: null })
    await set(d, { hold: true })
    await ai.getByRole('button', { name: 'Sign in to Claude Code' }).click()
    await expect(radio(ai, 'Claude')).toHaveAccessibleDescription('Finish signing in to Claude Code in your browser.')
    const cancel = ai.getByRole('button', { name: 'Cancel signing in to Claude Code' })
    await expect(cancel).toBeFocused()
    await cancel.click()
    await expect(ai.getByRole('button', { name: 'Sign in to Claude Code' })).toBeVisible()
    await expect(ai.getByRole('alert')).toHaveCount(0)
    expect(await focused(d)).not.toBe('body')
    expect((await seen(d)).map((a) => a.a)).toEqual(['ai_login', 'ai_login_cancel'])
  } finally {
    await close(d)
  }
})

test('a subscription that is not installed or signed out cannot be chosen, and offers its fix', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: missing, codex: signedOut, selected: 'none', active: 'none', saved: false, problem: null })
    await expect(radio(ai, 'Claude')).toBeDisabled()
    await expect(radio(ai, 'ChatGPT')).toBeDisabled()
    await expect(radio(ai, 'No AI')).toBeChecked()
    await expect(radio(ai, 'Claude')).toHaveAccessibleDescription('Claude Code isn’t installed on this computer.')
    await expect(radio(ai, 'ChatGPT')).toHaveAccessibleDescription('Sign in to Codex to use your ChatGPT subscription.')
    await ai.getByRole('button', { name: 'Install Claude Code' }).click()
    await expect.poll(() => seen(d)).toEqual([{ a: 'open_url', url: 'https://code.claude.com/docs/en/setup' }])
  } finally {
    await close(d)
  }
})

test('a choice shows at once, and one that could not be saved goes back and says why', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: ok, codex: ok, selected: 'claude', active: 'claude', saved: false, problem: null })
    await radio(ai, 'ChatGPT').click()
    await expect(radio(ai, 'ChatGPT')).toBeChecked()
    await expect.poll(async () => (await seen(d)).map((a) => a.provider)).toEqual(['codex'])
    await set(d, { refuse: 'ai_select' })
    await radio(ai, 'No AI').click()
    await expect(radio(ai, 'No AI')).toBeChecked()
    await expect(ai.getByRole('alert')).toHaveText('Couldn’t save this choice.')
    await expect(radio(ai, 'ChatGPT')).toBeChecked()
    expect((await seen(d)).map((a) => a.provider)).toEqual(['codex', 'none'])
  } finally {
    await close(d)
  }
})

test('arrowing through the choices saves only where they stop, and keeps focus on the radios', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: ok, codex: ok, selected: 'claude', active: 'claude', saved: true, problem: null })
    await radio(ai, 'Claude').focus()
    await d.window.keyboard.press('ArrowDown')
    await d.window.keyboard.press('ArrowDown')
    await d.window.keyboard.press('ArrowDown')
    await expect(radio(ai, 'No AI')).toBeChecked()
    await expect(radio(ai, 'No AI')).toBeFocused()
    await expect.poll(async () => (await seen(d)).map((a) => a.provider)).toEqual(['none'])
    await expect(radio(ai, 'No AI')).toBeFocused()
  } finally {
    await close(d)
  }
})

test('a slow check never undoes a newer choice, and coming back to the window checks at most once in a while', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: ok, codex: ok, selected: 'claude', active: 'claude', saved: false, problem: null })
    await expect.poll(() => checks(d)).toBe(1)
    await d.window.evaluate(() => window.dispatchEvent(new Event('focus')))
    await d.window.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(await checks(d)).toBe(1)
    await d.window.waitForTimeout(5_100)
    await set(d, { slow: 1_500 })
    await d.window.evaluate(() => window.dispatchEvent(new Event('focus')))
    await d.window.evaluate(() => window.dispatchEvent(new Event('focus')))
    await radio(ai, 'ChatGPT').click()
    await expect.poll(async () => (await seen(d)).map((a) => a.provider)).toEqual(['codex'])
    await d.window.waitForTimeout(2_000)
    await expect(radio(ai, 'ChatGPT')).toBeChecked()
    expect(await checks(d)).toBe(3)
  } finally {
    await close(d)
  }
})

test('adding a key when nothing is chosen saves it and chooses it, and a failed check keeps a half-typed key', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: missing, codex: missing, selected: 'none', active: 'none', saved: false, problem: null })
    await expect(radio(ai, 'Anthropic API key')).toBeDisabled()
    await expect(radio(ai, 'Anthropic API key')).toHaveAccessibleDescription('No key saved.')
    await ai.getByRole('button', { name: 'Add key' }).click()
    const field = ai.getByRole('textbox', { name: 'Anthropic API key' })
    await field.fill('sk-ant-test-only')
    await set(d, { failChecks: true })
    await d.window.waitForTimeout(5_100)
    await d.window.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(ai.getByRole('alert')).toContainText('Daylens couldn’t check your AI options.')
    await expect(field).toHaveValue('sk-ant-test-only')
    await set(d, { failChecks: false })
    await ai.getByRole('button', { name: 'Save' }).click()
    await expect(radio(ai, 'Anthropic API key')).toBeChecked()
    await expect(radio(ai, 'Anthropic API key')).toHaveAccessibleDescription('Saved. Billed to your Anthropic account.')
    expect((await seen(d)).map((a) => a.a)).toEqual(['ai_key_save', 'ai_select'])
    expect(await focused(d)).not.toBe('body')
  } finally {
    await close(d)
  }
})

test('double-clicking Sign in starts the sign-in and does not cancel it', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: signedOut, codex: signedOut, selected: 'none', active: 'none', saved: false, problem: null })
    await set(d, { hold: true })
    await ai.getByRole('button', { name: 'Sign in to Claude Code' }).dblclick()
    await d.window.waitForTimeout(300)
    await expect(radio(ai, 'Claude')).toHaveAccessibleDescription('Finish signing in to Claude Code in your browser.')
    expect((await seen(d)).map((a) => a.a)).toEqual(['ai_login'])
  } finally {
    await close(d)
  }
})

test('leaving Settings › AI during a sign-in and coming back still shows it, and it can be cancelled', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: signedOut, codex: signedOut, selected: 'none', active: 'none', saved: false, problem: null })
    await set(d, { hold: true })
    await ai.getByRole('button', { name: 'Sign in to Claude Code' }).click()
    await expect(radio(ai, 'Claude')).toHaveAccessibleDescription('Finish signing in to Claude Code in your browser.')
    await d.window.getByRole('tab', { name: 'General', exact: true }).click()
    await expect(ai).toHaveCount(0)
    const back = await openAi(d)
    await expect(radio(back, 'Claude')).toHaveAccessibleDescription('Finish signing in to Claude Code in your browser.')
    await back.getByRole('button', { name: 'Cancel signing in to Claude Code' }).click()
    await expect(back.getByRole('button', { name: 'Sign in to Claude Code' })).toBeVisible()
    expect(await focused(d)).not.toBe('body')
    expect((await seen(d)).map((a) => a.a)).toEqual(['ai_login', 'ai_login_cancel'])
  } finally {
    await close(d)
  }
})

test('a choice made just before leaving Settings › AI is saved', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: ok, codex: ok, selected: 'claude', active: 'claude', saved: false, problem: null })
    await radio(ai, 'ChatGPT').click()
    await d.window.getByRole('tab', { name: 'General', exact: true }).click()
    await expect.poll(async () => (await seen(d)).map((a) => a.provider)).toEqual(['codex'])
    await expect(radio(await openAi(d), 'ChatGPT')).toBeChecked()
  } finally {
    await close(d)
  }
})

test('a saved choice stays chosen when the check after it fails', async () => {
  const d = await launch()
  try {
    const ai = await aiTab(d, { claude: ok, codex: ok, selected: 'claude', active: 'claude', saved: false, problem: null })
    await set(d, { failChecks: true })
    await radio(ai, 'ChatGPT').click()
    await expect(ai.getByRole('alert')).toContainText('Daylens couldn’t check your AI options.')
    await expect(radio(ai, 'ChatGPT')).toBeChecked()
  } finally {
    await close(d)
  }
})

test('a saved key that cannot be read says so instead of no key saved', async () => {
  const d = await launch()
  try {
    const keyError = 'The saved key can’t be read on this computer. Enter it again.'
    const ai = await aiTab(d, { claude: missing, codex: missing, selected: 'api', active: 'none', saved: false, keyError, problem: null })
    await expect(radio(ai, 'Anthropic API key')).toHaveAccessibleDescription(keyError)
    await expect(ai.getByRole('button', { name: 'Add key' })).toBeVisible()
  } finally {
    await close(d)
  }
})
