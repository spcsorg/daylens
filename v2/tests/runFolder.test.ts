// `npm test` itself, on a stand-in test that makes a folder the way tests do, then fails.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { tempDir } from './support/tmp.ts'

const v2 = path.join(import.meta.dirname, '..')

test('a run leaves nothing in the temp folder, even when a test fails', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(v2, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
  const temp = tempDir('dl-run-')
  const standIn = path.join(tempDir('dl-stand-in-'), 'leaves.test.mjs')
  writeFileSync(standIn, `import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
test('leaves a folder', () => {
  console.log('made', mkdtempSync(path.join(os.tmpdir(), 'left-')))
  throw new Error('on purpose')
})
`)
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  for (const name of ['test', 'test:gold']) {
    const flags = scripts[name]!.split(' ').filter((arg) => arg.startsWith('--'))
    const run = spawnSync(process.execPath, [...flags, standIn], { cwd: v2, env: { ...env, TMPDIR: temp, TEMP: temp, TMP: temp }, encoding: 'utf8' })
    assert.equal(run.status, 1, run.stderr)
    assert.ok(/made (.+)/.exec(run.stdout)?.[1]?.startsWith(temp), run.stdout)
    assert.deepEqual(readdirSync(temp), [], name)
  }
})
