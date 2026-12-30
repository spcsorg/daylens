// A stand-in for the other Daylens on the computer. Opened, it keeps what it was handed, says its window is there as the
// real one does, and ends once the first has had time to see it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { World } from '../app/tools/world.ts'
import Database from 'better-sqlite3'
import { otherThan, type Edition } from '../app/shared/edition.ts'
import { TURN_FILE } from '../capture/turn.ts'

const NAMES = { personal: 'Daylens', enterprise: 'Daylens Enterprise' }

export const switchDir = (w: World) => path.join(w.root, 'switch')
const read = (w: World, name: string) => JSON.parse(readFileSync(path.join(switchDir(w), name), 'utf8'))

/** What the other was handed when it opened. */
export const handed = (w: World) => read(w, 'handed.json')

export function installOther(w: World, edition: Edition, cancel = false): void {
  const dir = switchDir(w)
  mkdirSync(dir, { recursive: true })
  w.env.DAYLENS_SWITCH_DIR = dir
  const app = path.join(dir, NAMES[edition])
  writeFileSync(path.join(dir, 'other.cjs'), `const fs = require('node:fs')
const file = ${JSON.stringify(path.join(dir, 'open.json'))}
const was = JSON.parse(fs.readFileSync(file, 'utf8'))
fs.writeFileSync(${JSON.stringify(path.join(dir, 'handed.json'))}, JSON.stringify(was))
fs.writeFileSync(file, JSON.stringify({ open: ${JSON.stringify(edition)}, pid: process.pid, at: was.at, shown: true, waiting: ${cancel} }))
if (${cancel}) setTimeout(() => {
  const current = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...current, cancelled: true }))
}, 1500)
else setTimeout(() => {}, 5000)
`)
  writeFileSync(app, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, 'other.cjs')}"\n`, { mode: 0o755 })
  writeFileSync(path.join(dir, `${edition}.json`), JSON.stringify({ path: app }))
}

/** Which of the two recorded last, if either has. */
export function recordedLast(w: World): Edition | undefined {
  const file = path.join(switchDir(w), TURN_FILE)
  if (!existsSync(file)) return
  const db = new Database(file, { readonly: true })
  try {
    return db.prepare('SELECT recorded FROM turn').pluck().get() as Edition | undefined
  } finally {
    db.close()
  }
}

/** The other has recorded and hands back, as when the person switches from it. */
export function handBack(w: World, to: Edition, bounds: { x: number; y: number; width: number; height: number }): void {
  const db = new Database(path.join(switchDir(w), TURN_FILE))
  db.prepare('UPDATE turn SET recorded = ?').run(otherThan(to))
  db.close()
  writeFileSync(path.join(switchDir(w), 'open.json'), JSON.stringify({ open: to, pid: 0, at: Date.now(), bounds }))
}
