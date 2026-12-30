import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cliEnv, findCli, invocation, launchCli } from '../../retrieval/cli.ts'
import { cancelSignIn, chosenProvider, claudeStatus, login, selectProvider, signIn, signingIn, stopServer, subscription } from '../../app/main/subscriptions.ts'

test('a short desktop PATH finds the local install and ignores relative entries', async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli home '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = path.join(home, '.local', 'bin')
  mkdirSync(dir, { recursive: true })
  const binary = path.join(dir, process.platform === 'win32' ? 'claude.cmd' : 'claude')
  writeFileSync(binary, '', { mode: 0o755 })
  assert.equal(await findCli('claude', { PATH: '.', HOME: home }), binary)
})

test('on Windows, an AI installed while Daylens is open is found though PATH never changes for it', { skip: process.platform !== 'win32' }, async (t) => {
  for (const [name, dir] of [
    ['codex', 'Programs\\OpenAI\\Codex\\bin'],
    ['codex', 'Microsoft\\WinGet\\Links'],
    ['claude', 'Microsoft\\WinGet\\Links'],
    ['claude', 'Microsoft\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe'],
  ] as const) {
    const home = mkdtempSync(path.join(os.tmpdir(), 'windows home '))
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const env = { PATH: 'C:\\Windows\\System32', HOME: home, APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local') }
    const file = path.join(env.LOCALAPPDATA, dir, `${name}.exe`)
    assert.equal(await findCli(name, env), null)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, '')
    assert.equal(await findCli(name, env), file)
  }
})

test('the Windows npm shim preserves empty arguments and rejects shell input', () => {
  const file = 'C:\\Program Files\\npm\\claude.cmd'
  const cmd = invocation(file, ['--tools', '', '--json-schema', '{"type":"object"}'], 'win32')
  assert.match(cmd.command, /cmd\.exe$/i)
  assert.match(cmd.args.at(-1)!, /"--tools" "" "--json-schema"/)
  assert.throws(() => invocation(file, ['& bad'], 'win32'))
  assert.deepEqual(invocation('codex.exe', ['app-server'], 'win32').args, ['app-server'])
})

test('the interactive login shell can find an nvm installation outside the desktop PATH', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'shell fixture '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const shell = path.join(home, 'shell')
  const cli = path.join(home, 'codex')
  writeFileSync(cli, '', { mode: 0o755 })
  writeFileSync(shell, '#!/bin/sh\n[ "$1" = "-ilc" ] && [ "$2" = "command -v codex" ] && echo "$HOME/codex"\n', { mode: 0o755 })
  assert.equal(await findCli('codex', { PATH: '/usr/bin:/bin', HOME: home, SHELL: shell }), cli)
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

test('No AI is shown as chosen only once it was chosen, so it can always be picked to turn AI off', () => {
  assert.equal(chosenProvider(undefined, false), null)
  assert.equal(chosenProvider(undefined, true), 'api')
  assert.equal(chosenProvider('none', true), 'none')
  assert.equal(chosenProvider('claude', false), 'claude')
})

test('only a subscription login counts and no personal account fields are returned', () => {
  assert.deepEqual(claudeStatus({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max', email: 'test@example.invalid' }), { signedIn: true, plan: 'max' })
  assert.deepEqual(claudeStatus({ loggedIn: true, authMethod: 'api_key' }), { signedIn: false, plan: null })
})

test('discovery is not consent and losing a subscription never switches to a paid key', () => {
  assert.equal(selectProvider(undefined, true, false), 'none')
  assert.equal(selectProvider(undefined, true, true), 'api')
  assert.equal(selectProvider('claude', true, true), 'claude')
  assert.equal(selectProvider('codex', false, true), 'none')
  assert.equal(selectProvider('codex', false, false), 'none')
  assert.equal(selectProvider('none', true, true), 'none')
})

test('a login wrapper cannot hold the status pipes open past the timeout', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli timeout '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  writeFileSync(path.join(home, 'codex'), '#!/bin/sh\n/bin/sleep 5 &\nwait\n', { mode: 0o755 })
  const start = Date.now()
  const r = await login('codex', { HOME: home, PATH: home }, 1500)
  assert.deepEqual(r, { ok: false, error: 'Codex sign-in timed out. Try again.' })
  assert.ok(Date.now() - start < 4000)
})

test('a sign-in check that is too slow keeps what the command last said, and never takes one it never gave', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli slow '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, PATH: home }
  const says = (provider: 'claude' | 'codex', text: string) => writeFileSync(path.join(home, provider), `#!/bin/sh\n${text}\n`, { mode: 0o755 })
  const slow = async (provider: 'claude' | 'codex') => (says(provider, 'exec /bin/sleep 5'), (await subscription(provider, false, env, 200)).status)
  const out = { installed: true, signedIn: false, plan: null }
  assert.deepEqual(await slow('claude'), out)
  assert.deepEqual(await slow('codex'), out)
  const claude = async (authMethod: string) => (says('claude', `echo '${JSON.stringify({ loggedIn: true, authMethod, subscriptionType: 'max' })}'`), subscription('claude', false, env))
  await claude('claude.ai')
  assert.deepEqual(await slow('claude'), { installed: true, signedIn: true, plan: 'max' })
  await claude('console')
  assert.deepEqual(await slow('claude'), out)
  says('codex', 'echo "Logged in using ChatGPT"')
  await subscription('codex', false, env)
  assert.deepEqual(await slow('codex'), { ...out, signedIn: true })
})

test('a chosen Codex too busy to say who is signed in keeps what it last said', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'codex slow '))
  t.after(() => (stopServer(), rmSync(home, { recursive: true, force: true })))
  const env = { HOME: home, PATH: home }
  writeFileSync(path.join(home, 'codex'), '#!/bin/sh\n[ "$1" = login ] && echo "Logged in using ChatGPT" && exit\nexec /bin/sleep 20\n', { mode: 0o755 })
  await subscription('codex', false, env)
  const start = Date.now()
  assert.equal((await subscription('codex', true, env, 200)).status.signedIn, true)
  assert.ok(Date.now() - start < 4000)
})

test('a shell that takes a few seconds to open still finds the command', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'slow shell '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const shell = path.join(home, 'shell')
  const cli = path.join(home, 'codex')
  writeFileSync(cli, '', { mode: 0o755 })
  writeFileSync(shell, '#!/bin/sh\n/bin/sleep 4\necho "$HOME/codex"\n', { mode: 0o755 })
  assert.equal(await findCli('codex', { PATH: '/usr/bin:/bin', HOME: home, SHELL: shell }), cli)
})

test('switching away while finding Codex prevents the stale probe from launching a server', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli stale '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const marker = path.join(home, 'started')
  writeFileSync(path.join(home, 'codex'), `#!/bin/sh\n: > "${marker}"\n`, { mode: 0o755 })
  const probe = subscription('codex', true, { HOME: home, PATH: home })
  stopServer()
  await probe
  assert.equal(existsSync(marker), false)
})

test('login and a cold status check find node beside a local npm install without starting the server', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli login '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = path.join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  symlinkSync(process.execPath, path.join(bin, 'node'))
  const codex = path.join(bin, 'codex')
  writeFileSync(codex, `#!/usr/bin/env node
    if (process.argv[2] !== 'login') process.exit(2)
    if (process.argv[3] === 'status') console.error('Logged in using ChatGPT')
  `, { mode: 0o755 })
  const env = { PATH: '/usr/bin:/bin', HOME: home }
  assert.deepEqual(await login('codex', env), { ok: true })
  const result = await subscription('codex', false, env)
  assert.equal(result.status.signedIn, true)
  assert.equal(result.codex, undefined)
  writeFileSync(codex, '#!/usr/bin/env node\nsetInterval(() => {}, 5000)')
  const timeout = await login('codex', env, 50)
  assert.equal(timeout.ok, false)
  if (!timeout.ok) assert.match(timeout.error, /timed out/)
  const signing = new AbortController()
  const started = Date.now()
  const cancelling = login('codex', env, 60_000, signing.signal)
  setTimeout(() => signing.abort(), 100)
  assert.deepEqual(await cancelling, { ok: false, error: 'Codex sign-in was cancelled.' })
  assert.ok(Date.now() - started < 10_000)
  const ran = path.join(home, 'ran')
  writeFileSync(codex, `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(ran)}, '')\nsetInterval(() => {}, 5000)`)
  const early = new AbortController()
  const before = Date.now()
  const finding = login('codex', env, 3_000, early.signal)
  early.abort()
  assert.deepEqual(await finding, { ok: false, error: 'Codex sign-in was cancelled.' })
  assert.ok(Date.now() - before < 2_000, `took ${Date.now() - before} ms`)
  assert.equal(existsSync(ran), false)
})

test('a sign-in that fails blames the connection only when the command does, not for the address it prints', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli login '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const env = { HOME: home, PATH: home }
  const says = (text: string) => writeFileSync(path.join(home, 'codex'), `#!/bin/sh\necho '${text}' >&2\nexit 1\n`, { mode: 0o755 })
  says('If your browser did not open, visit https://auth.example.com/authorize?scope=openid%20profile%20offline_access&state=x')
  assert.deepEqual(await login('codex', env), { ok: false, error: 'Codex couldn’t finish signing in. Try again in your terminal.' })
  writeFileSync(path.join(home, 'claude'), '#!/bin/sh\necho "failed to open browser" >&2\nexit 1\n', { mode: 0o755 })
  assert.deepEqual(await login('claude', env), { ok: false, error: 'Claude Code couldn’t open your browser. Check your default browser and try again.' })
  says('You are offline.')
  assert.deepEqual(await login('codex', env), { ok: false, error: 'Check your connection and sign in to Codex again.' })
})

test('signing in again while a sign-in runs starts over, and the one running can be found and cancelled', { skip: process.platform === 'win32' }, async (t) => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'cli sign in '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const bin = path.join(home, '.local', 'bin')
  mkdirSync(bin, { recursive: true })
  symlinkSync(process.execPath, path.join(bin, 'node'))
  writeFileSync(path.join(bin, 'codex'), '#!/usr/bin/env node\nsetInterval(() => {}, 5000)', { mode: 0o755 })
  const env = { PATH: '/usr/bin:/bin', HOME: home }
  const first = signIn('codex', env, 60_000)
  assert.deepEqual(signingIn(), ['codex'])
  const second = signIn('codex', env, 60_000)
  assert.deepEqual(await first, { ok: false, error: 'Codex sign-in was cancelled.' })
  assert.deepEqual(signingIn(), ['codex'])
  cancelSignIn('codex')
  assert.deepEqual(await second, { ok: false, error: 'Codex sign-in was cancelled.' })
  assert.deepEqual(signingIn(), [])
})
