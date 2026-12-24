// A release an installed Daylens can't update from is refused before anyone's copy meets it.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { updateProblems } from '../../app/package/checkUpdateFiles.ts'

const EXE = 'Daylens-2.0.0-beta.3-win-x64.exe'
const sha = (text: string) => createHash('sha512').update(text).digest('base64')

test('a release without the Windows pair, or with one that doesn’t match, is refused', async (t) => {
  const found = async (tag: string, files: Record<string, string>) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'daylens-release-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text)
    return updateProblems(tag, dir)
  }
  const yml = `version: 2.0.0-beta.3\nfiles:\n  - url: ${EXE}\n    sha512: ${sha('installer')}\n    size: 9\npath: ${EXE}\nsha512: ${sha('installer')}\nreleaseDate: '2027-01-08T00:00:00.000Z'\n`
  assert.deepEqual(await found('v2.0.0-beta.3', { 'latest.yml': yml, [EXE]: 'installer' }), [])
  assert.deepEqual(await found('v2.0.0-beta.4', { 'latest-mac.yml': yml }), ['there is no latest.yml, so no Windows copy can update'])
  assert.deepEqual(await found('v2.0.0-beta.3', { 'latest.yml': yml }), [`latest.yml names ${EXE}, which isn’t there`])
  assert.deepEqual(await found('v2.0.0-beta.3', { 'latest.yml': yml, [EXE]: 'another run’s installer' }), [`${EXE} isn’t the one latest.yml was made for`])
  assert.deepEqual(await found('2.0.0-beta.3', { 'latest.yml': yml, [EXE]: 'installer' }), ['the tag is 2.0.0-beta.3, not v2.0.0-beta.3'])

  const legacy = `path: ${EXE}\nsha512: ${sha('installer')}\n`
  const check = (manifest: string) => found('v2.0.0-beta.3', { 'latest.yml': `version: 2.0.0-beta.3\n${manifest}`, [EXE]: 'installer' })
  const files = `files:
  - url: notes.zip
    sha512: ${sha('notes')}
  - url: other-arm64.exe
    sha512: ${sha('arm')}
  - url: ${EXE}
    sha512: ${sha('installer')}
`
  await t.test('the x64 installer wins even when the legacy path is valid', async () => {
    assert.deepEqual(await check(files.replace(EXE, 'missing-x64.exe') + legacy), ['latest.yml names missing-x64.exe, which isn’t there'])
  })
  await t.test('a release with only another processor’s installer is refused', async () => {
    const arm = EXE.replace('x64', 'arm64')
    const only = `version: 2.0.0-beta.3\nfiles:\n  - url: ${arm}\n    sha512: ${sha('arm')}\n`
    assert.deepEqual(await found('v2.0.0-beta.3', { 'latest.yml': only, [arm]: 'arm' }), ['latest.yml has no x64 Windows installer'])
  })
  await t.test('the selected installer needs its own checksum', async () => {
    assert.deepEqual(await check(files.replace(sha('installer'), sha('other')) + legacy), [`${EXE} isn’t the one latest.yml was made for`])
    assert.deepEqual(await check(files.replace(sha('installer'), '') + legacy), ['latest.yml is invalid or missing file details'])
  })
  await t.test('the file list works without a legacy path and ignores a stale one', async () => {
    assert.deepEqual(await check(files), [])
    assert.deepEqual(await check(files + legacy.replace(EXE, 'old.exe')), [])
  })
  await t.test('only absent or empty files use the legacy installer', async () => {
    assert.deepEqual(await check(legacy), [])
    assert.deepEqual(await check('files: []\n' + legacy), [])
    assert.deepEqual(await check(`files:\n  - url: notes.zip\n    sha512: ${sha('notes')}\n` + legacy), ['latest.yml has no x64 Windows installer'])
  })
})
