import assert from 'node:assert/strict'
import { once } from 'node:events'
import os from 'node:os'
import { test } from 'node:test'
import { cliEnv, launchCli } from '../../retrieval/cli.ts'
import { stopClis } from '../../retrieval/cliProcess.ts'

const idle = () => launchCli(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: os.tmpdir(), env: cliEnv(), windowsHide: true })

test('stopping ends the commands already running, and one that starts afterwards', { timeout: 20_000 }, async (t) => {
  const early = idle()
  t.after(() => early.kill('SIGKILL'))
  const ended = once(early, 'close')
  await stopClis()
  await ended
  const late = idle()
  t.after(() => late.kill('SIGKILL'))
  await once(late, 'close')
})
