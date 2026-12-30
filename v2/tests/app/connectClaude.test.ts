import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectClaude } from '../../app/main/connectClaude.ts'

function fixture(installed: boolean, signedIn = false) {
  const calls: string[] = []
  const ops = {
    check: async () => {
      calls.push('check')
      return { installed, signedIn }
    },
    install: async (command: string, args: string[]) => {
      calls.push(command + ' ' + args.join(' '))
      installed = true
    },
    login: async () => {
      calls.push('sign in')
      return { ok: true as const }
    },
  }
  return { calls, ops }
}

test('Windows installs only Claude Code for this user, confirms discovery and then signs in', async () => {
  const { calls, ops } = fixture(false)
  assert.deepEqual(await connectClaude(ops, 'C:\\User\\Local'), { ok: true })
  assert.deepEqual(calls, [
    'check',
    'C:\\User\\Local\\Microsoft\\WindowsApps\\winget.exe install --id Anthropic.ClaudeCode --exact --source winget --scope user --silent --disable-interactivity --accept-source-agreements --accept-package-agreements',
    'check', 'sign in',
  ])
})

test('a connected account needs no installer or browser and an existing copy only needs sign-in', async () => {
  for (const signedIn of [true, false]) {
    const { calls, ops } = fixture(true, signedIn)
    assert.deepEqual(await connectClaude(ops, undefined), { ok: true })
    assert.deepEqual(calls, signedIn ? ['check'] : ['check', 'sign in'])
  }
})

test('unavailable App Installer, offline installs and missing binaries stop before login', async () => {
  for (const scenario of ['absent', 'offline', 'missing']) {
    const { calls, ops } = fixture(false)
    ops.install = async () => { if (scenario === 'offline') throw new Error('private diagnostic') }
    const r = await connectClaude(ops, scenario === 'absent' ? undefined : 'C:\\Local')
    assert.ok(!r.ok)
    assert.match(r.error, /Claude Code/)
    assert.doesNotMatch(r.error, /terminal|private diagnostic/)
    assert.ok(!calls.includes('sign in'))
  }
})
