import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { inventedStudyWorld, openStudy } from '../../app/main/study.ts'
import type { SessionView } from '../../app/shared/sessions.ts'
import { studyBlock } from '../../app/shared/study.ts'

const start = new Date(2031, 2, 4, 10).getTime()
const session: SessionView = {
  start_ms: start, end_ms: start + 80_000, ms: 75_100, current: false, edited: false, hour_ms: start, studyReady: true,
  title: 'Secret memo', summary: 'Private notes', work: [{ key: 'a', color: 1, name: 'Private client', ms: 75_100 }],
  places: [{ app: { id: 'browser', name: 'Google Chrome' }, site: 'private.example' }],
}

test('only completed single-app blocks recorded since joining qualify', () => {
  assert.equal(studyBlock(session, start + 1), null)
  for (const change of [{ ms: null }, { current: true }, { ms: 0 }, { recorded: session }, { places: [] },
    { places: [...session.places, { app: { id: 'notes', name: 'Notes' }, site: null }] }]) {
    assert.equal(studyBlock({ ...session, ...change }, start), null)
  }
  assert.deepEqual(studyBlock(session, new Date(2031, 2, 3, 23).getTime()), { day: 2, category: 'Browser', seconds: 75 })
  assert.equal(studyBlock({ ...session, places: [{ app: { id: 'x', name: 'Private name' }, site: null }] }, start)?.category, 'Other')
})

test('no receiver before Continue and a saved label, only six fields, corrections replace, off erases', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'study-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'study-inbox.json')
  const rows = () => JSON.parse(readFileSync(file, 'utf8')).rows
  const study = openStudy(dir)
  assert.equal(study.status().phase, 'new')
  assert.throws(() => study.preview(session))
  assert.throws(() => study.label('P1'))
  study.choose(false)
  assert.equal(openStudy(dir).status().phase, 'off')
  assert.throws(() => study.preview(session))
  study.choose(true, start)
  const preview = study.preview(session)
  assert.throws(() => study.label('Private project'))
  assert.equal(existsSync(file), false)
  study.label('P1')
  assert.match(preview.study, /^[0-9a-f-]{36}$/)
  assert.notEqual(preview.study, preview.block)
  assert.deepEqual(rows(), [{ study: preview.study, block: preview.block, day: 1, category: 'Browser', seconds: 75, label: 'P1' }])
  const again = openStudy(dir)
  assert.deepEqual(again.preview(session), rows()[0])
  again.label('mixed')
  assert.deepEqual(rows(), [{ ...preview, label: 'mixed' }])
  again.preview(session)
  again.choose(false)
  assert.throws(() => again.label('P2'))
  assert.equal(existsSync(file), false)
  assert.equal(openStudy(dir).status().phase, 'off')
  again.choose(true, start + 1)
  assert.throws(() => again.preview(session))
})

test('a skipped preview leaves nothing behind; stale previews cannot save a different block', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'study-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const study = openStudy(dir)
  study.choose(true, start)
  const first = study.preview(session)
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'study.json'), 'utf8')).blocks, {})
  const next = study.preview({ ...session, start_ms: start + 100_000, end_ms: start + 180_000 })
  assert.throws(() => study.label('P1', first.block))
  study.label('unknown', next.block)
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'study-inbox.json'), 'utf8')).rows, [{ ...next, label: 'unknown' }])
})

test('failed withdrawal stays stopped across restarts and never deletes another inbox', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'study-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const study = openStudy(dir)
  study.choose(true, start)
  study.preview(session)
  study.label('none')
  const file = path.join(dir, 'study-inbox.json')
  const original = readFileSync(file)
  writeFileSync(file, JSON.stringify({ receipt: 'different', rows: [] }))
  assert.throws(() => study.choose(false))
  const again = openStudy(dir)
  assert.equal(again.status().phase, 'deleting')
  assert.throws(() => again.preview(session))
  assert.throws(() => again.choose(true))
  assert.equal(existsSync(file), true)
  writeFileSync(file, original)
  again.choose(false)
  assert.equal(existsSync(file), false)
  assert.equal(again.status().phase, 'off')
})

test('a study rehearsal needs all three isolated folders and the invented browser socket', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'daylens-world-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = path.join(root, 'home')
  const data = path.join(root, 'data')
  const shell = path.join(root, 'shell')
  const socket = process.platform === 'win32' ? `\\\\.\\pipe\\daylens-${path.basename(root)}` : path.join(root, 'browser.sock')
  for (const folder of [home, data, shell]) mkdirSync(folder)
  assert.equal(inventedStudyWorld(home, data, shell, socket), true)
  assert.equal(inventedStudyWorld(home, data, shell, socket + '-another'), false)
  rmSync(data, { recursive: true })
  symlinkSync(shell, data, 'junction')
  assert.equal(inventedStudyWorld(home, data, shell, socket), false)
})
