import type { Action, ActionResult } from '../app/shared/types.ts'
import Database from 'better-sqlite3'
import { DB_FILE } from '../capture/store.ts'
import { test, expect } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { close, launch } from './daylens.ts'

test.skip(process.platform === 'win32', 'source stand-in helper does not launch on Windows; packaged checks run separately')

test('key actions validate before replacing, keep encrypted bytes on failure, and report storage failures', async () => {
  const d = await launch({ world: 'empty', paused: true })
  try {
    await d.app.evaluate(({ safeStorage }) => {
      safeStorage.isEncryptionAvailable = () => true
      safeStorage.encryptString = text => Buffer.from([...Buffer.from(text)].map(b => b ^ 0x5a))
      safeStorage.decryptString = bytes => Buffer.from([...bytes].map(b => b ^ 0x5a)).toString()
      const state = globalThis as typeof globalThis & { probeMode?: string; probeCalls?: number }
      state.probeMode = 'valid'
      state.probeCalls = 0
      globalThis.fetch = async (_url, options) => {
        state.probeCalls!++
        const body = JSON.parse(options?.body as string)
        if (body.model !== 'claude-opus-5-5' || body.max_tokens !== 1 || body.messages[0].content !== 'Reply OK.') throw new Error('unexpected probe')
        const credit = state.probeMode === 'credit'
        return new Response(JSON.stringify(credit ? { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low.' } } : { id: 'msg_probe', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: 'O' }], stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } }), { status: credit ? 400 : 200, headers: { 'content-type': 'application/json' } })
      }
    })
    const action = (a: { a: 'ai_key_save'; key: string } | { a: 'ai_key_test' | 'ai_key_clear' | 'ai_status' }) => d.window.evaluate(a => (window as unknown as Window & { daylens: { action(a: Action): Promise<ActionResult> } }).daylens.action(a), a)
    expect(await action({ a: 'ai_key_save', key: 'sk-invented-old' })).toEqual({ ok: true })
    const ledger = new Database(path.join(d.world.data, DB_FILE))
    try {
    const usage = () => ledger.prepare('SELECT kind, model, input_tokens, output_tokens, cost_micro_usd FROM usage_ledger').all()
    expect(usage()).toEqual([{ kind: 'key_test', model: 'claude-opus-5-5', input_tokens: 8, output_tokens: 1, cost_micro_usd: 52 }])
    const file = path.join(d.world.data, 'anthropic-key')
    const original = readFileSync(file)
    expect(original.includes(Buffer.from('sk-invented-old'))).toBe(false)
    await d.app.evaluate(() => { (globalThis as typeof globalThis & { probeMode: string }).probeMode = 'credit' })
    expect(await action({ a: 'ai_key_save', key: 'sk-invented-replacement' })).toEqual({ ok: false, error: expect.stringContaining('out of credit') })
    expect(readFileSync(file).equals(original)).toBe(true)
    expect(usage()).toHaveLength(1)
    expect(await action({ a: 'ai_status' })).toEqual({ ok: true, result: { saved: true } })
    await d.app.evaluate(({ safeStorage }) => {
      ;(globalThis as typeof globalThis & { probeMode: string }).probeMode = 'valid'
      safeStorage.encryptString = () => { throw new Error('invented encryption failure') }
    })
    expect(await action({ a: 'ai_key_save', key: 'sk-invented-replacement' })).toEqual({ ok: false, error: 'The key couldn’t be saved. Try again.' })
    expect(readFileSync(file).equals(original)).toBe(true)
    await d.app.evaluate(({ safeStorage }) => { safeStorage.encryptString = text => Buffer.from([...Buffer.from(text)].map(b => b ^ 0x5a)) })
    expect(await action({ a: 'ai_key_save', key: 'sk-invented-replacement' })).toEqual({ ok: true })
    expect(readFileSync(file).equals(original)).toBe(false)
    expect(await action({ a: 'ai_key_test' })).toEqual({ ok: true })
    expect(usage()).toHaveLength(4)
    const replacement = readFileSync(file)
    ledger.exec("CREATE TRIGGER fail_key_usage BEFORE INSERT ON usage_ledger BEGIN SELECT RAISE(FAIL, 'invented write failure'); END")
    expect(await action({ a: 'ai_key_save', key: 'sk-invented-third' })).toEqual({ ok: false, error: 'Anthropic checked the key, but Daylens couldn’t save its test cost. No key was changed. Try again.' })
    expect(readFileSync(file).equals(replacement)).toBe(true)
    expect(usage()).toHaveLength(4)
    ledger.exec('DROP TRIGGER fail_key_usage')
    await d.app.evaluate(({ safeStorage }) => { safeStorage.decryptString = () => { throw new Error('invented decryption failure') } })
    expect(await action({ a: 'ai_key_test' })).toEqual({ ok: false, error: 'The saved key can’t be read on this computer. Enter it again.' })
    expect(await action({ a: 'ai_key_clear' })).toEqual({ ok: true })
    expect(await action({ a: 'ai_status' })).toEqual({ ok: true, result: { saved: false } })
    // A directory where the file belongs reproduces an OS removal failure on all platforms.
    mkdirSync(file)
    writeFileSync(path.join(file, 'keep'), 'invented')
    expect(await action({ a: 'ai_key_clear' })).toEqual({ ok: false, error: 'The key couldn’t be removed. Try again.' })
    } finally { ledger.close() }
  } finally { await close(d) }
})
