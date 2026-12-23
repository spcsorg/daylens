import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { resumeArgs, resumeScript } from '../../app/main/resumeAgent.ts'

test('a session id from a log is only ever an id', () => {
  assert.deepEqual(resumeArgs('Claude Code', '0c1f7a52-6a3b-4f8e'), ['claude', '--resume', '0c1f7a52-6a3b-4f8e'])
  assert.deepEqual(resumeArgs('Codex', '019a4c2e-7f1b'), ['codex', 'resume', '019a4c2e-7f1b'])
  for (const id of ['x; open -a Calculator', '$(id)aaaaaa', '--dangerously', 'a b c d e f g', '%PATH%%PATH%', '']) assert.equal(resumeArgs('Codex', id), null)
  assert.equal(resumeArgs('Another agent', '019a4c2e-7f1b'), null)
})

test('the terminal opens in the session’s own folder, whatever the folder is called', { skip: process.platform !== 'darwin' }, (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'resume '))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, `it's $(touch pwned) "here"; exit`)
  mkdirSync(dir)
  const file = path.join(root, 'Resume.command')
  writeFileSync(file, resumeScript(dir, ['pwd']))
  chmodSync(file, 0o700)
  assert.equal(execFileSync(file, { encoding: 'utf8' }).trim().split('/').pop(), path.basename(dir))
})
