import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cliEnv, findCli, invocation, launchCli } from '../../retrieval/cli.ts'
import { claudeStatus, selectProvider } from '../../app/main/subscriptions.ts'

test('a short desktop PATH finds the local install and ignores relative entries', async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli home '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, '.local', 'bin')
  mkdirSync(dir, { recursive: true })
  const binary = path.join(dir, process.platform === 'win32' ? 'claude.cmd' : 'claude')
  writeFileSync(binary, '', { mode: 0o755 })
  assert.equal(await findCli('claude', { PATH: '.', HOME: home }), binary)
})

test('the Windows npm shim preserves empty arguments and rejects shell input', () => {
  const file = 'C:\\Program Files\\npm\\claude.cmd'
  const cmd = invocation(file, ['--tools', '', '--json-schema', '{"type":"object"}'], 'win32')
  assert.match(cmd.command, /cmd\.exe$/i)
  assert.match(cmd.args.at(-1)!, /"--tools" "" "--json-schema"/)
  assert.throws(() => invocation(file, ['& bad'], 'win32'))
  assert.deepEqual(invocation('codex.exe', ['app-server'], 'win32').args, ['app-server'])
})

test('the installed command receives the schema and empty tool list intact', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli fixture '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const windows = process.platform === 'win32'
  const file = path.join(dir, windows ? 'claude.cmd' : 'claude')
  const echo = `#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))\n`
  if (windows) writeFileSync(path.join(dir, 'fixture.cjs'), echo)
  writeFileSync(file, windows ? '@echo off\r\nnode "%~dp0fixture.cjs" %*\r\n' : echo, { mode: 0o755 })
  const args = ['--tools', '', '--json-schema', '{"type":"object"}']
  const child = launchCli(file, args, { cwd: dir, env: cliEnv(), windowsHide: true })
  let out = ''
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stdin.end()
  assert.equal((await once(child, 'close'))[0], 0)
  assert.deepEqual(JSON.parse(out), args)
})

test('only a subscription login counts and no personal account fields are returned', () => {
  assert.deepEqual(claudeStatus({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'test@example.invalid' }), { signedIn: true, plan: 'max' })
  assert.deepEqual(claudeStatus({ loggedIn: true, authMethod: 'api_key' }), { signedIn: false, plan: null })
})

test('discovery is not consent, a saved key is a fallback, and off means local only', () => {
  assert.equal(selectProvider(undefined, true, false), 'none')
  assert.equal(selectProvider(undefined, true, true), 'api')
  assert.equal(selectProvider('claude', true, true), 'claude')
  assert.equal(selectProvider('codex', false, true), 'api')
  assert.equal(selectProvider('codex', false, false), 'none')
  assert.equal(selectProvider('none', true, true), 'none')
})
