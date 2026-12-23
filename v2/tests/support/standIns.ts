// Stand-ins for Claude Code and Codex that never answer and note each process they run as, so a test can count what is left.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tempDir } from './tmp.ts'

const SCRIPT = `#!/usr/bin/env node
const { existsSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const send = (m) => console.log(JSON.stringify(m))
const codex = path.basename(__filename).startsWith('codex')
if (process.argv.includes('status')) {
  if (codex) console.log('Logged in using ChatGPT')
  else send({ loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'max' })
  process.exit(0)
}
writeFileSync(path.join(__dirname, 'pids', (codex ? 'codex-' : 'claude-') + process.pid), '')
// Like a command that is busy: nothing but being stopped ends it.
setInterval(() => {}, 1000)
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l)
  if (m.method && existsSync(path.join(__dirname, 'quiet-' + m.method.replace('/', '-')))) return
  if (m.type === 'user') send({ type: 'system', subtype: 'init', tools: [] })
  if (m.method === 'initialize') send({ id: m.id, result: {} })
  if (m.method === 'account/read') send({ id: m.id, result: { account: { type: 'chatgpt' } } })
  if (m.method === 'model/list') send({ id: m.id, result: { data: [{ id: 'gpt-a', displayName: 'GPT A', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] } })
  if (m.method === 'config/read') send({ id: m.id, result: { config: { chatgpt_base_url: 'https://chatgpt.com/backend-api/' } } })
  if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 't' + m.id, ephemeral: true }, instructionSources: [] } })
  if (m.method === 'turn/start') send({ id: m.id, result: { turn: { id: 'turn' } } })
  if (m.method === 'turn/interrupt') send({ id: m.id, result: {} })
})
`

/** Puts them first on PATH for this test process, with a home folder of their own. */
export function standIns(): { running: (name: 'claude' | 'codex') => number; quiet: (method: string, on: boolean) => void } {
  const home = tempDir('daylens-stand-ins-')
  const bin = path.join(home, 'bin')
  const pids = path.join(bin, 'pids')
  mkdirSync(pids, { recursive: true })
  mkdirSync(path.join(home, '.codex'))
  for (const name of ['claude', 'codex']) {
    if (process.platform === 'win32') {
      writeFileSync(path.join(bin, `${name}.cjs`), SCRIPT)
      writeFileSync(path.join(bin, `${name}.cmd`), `@echo off\r\nnode "%~dp0${name}.cjs" %*\r\n`)
    } else writeFileSync(path.join(bin, name), SCRIPT, { mode: 0o755 })
  }
  for (const key of new Set(['PATH', ...Object.keys(process.env).filter((k) => k.toUpperCase() === 'PATH')])) process.env[key] = `${bin}${path.delimiter}${process.env[key] ?? ''}`
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude') })
  delete process.env.SHELL
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  // Codex never answers this one while it is on.
  const quiet = (method: string, on: boolean) => {
    const file = path.join(bin, `quiet-${method.replace('/', '-')}`)
    if (on) writeFileSync(file, '')
    else rmSync(file)
  }
  return { quiet, running: (name) => readdirSync(pids).filter((f) => f.startsWith(`${name}-`) && alive(Number(f.slice(name.length + 1)))).length }
}
