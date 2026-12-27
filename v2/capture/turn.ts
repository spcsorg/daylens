// Personal Daylens and Daylens Enterprise on one computer share a folder. Whichever records holds its lock until it
// stops, so there is never a second recorder, and the one that recorded last is written there.
import Database from 'better-sqlite3'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { otherThan, type Edition } from '../app/shared/edition.ts'
import { acquireWriterLock } from './store.ts'

export const TURN_FILE = 'turn.sqlite'

function open(file: string): { db: Database.Database; last: string | undefined } {
  const db = new Database(file)
  try {
    db.pragma('synchronous = FULL')
    db.exec('CREATE TABLE IF NOT EXISTS turn (one INTEGER PRIMARY KEY CHECK (one = 1), recorded TEXT NOT NULL)')
    return { db, last: db.prepare('SELECT recorded FROM turn').pluck().get() as string | undefined }
  } catch (err) {
    db.close()
    throw err
  }
}

/**
 * Takes the computer for this recorder, or throws: nothing may be recorded without it. `nothingBefore` runs when the
 * other may have recorded last, and must have saved in this record that nothing earlier joins it before it returns.
 * Only then is the turn claimed, so stopping at any point in between leaves the next start to do the same again.
 */
export function takeTurn(dir: string, me: Edition, nothingBefore: () => void): () => void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const release = acquireWriterLock(dir)
  try {
    const file = path.join(dir, TURN_FILE)
    let turn: ReturnType<typeof open>
    try {
      turn = open(file)
    } catch (err) {
      if (!/^SQLITE_(CORRUPT|NOTADB)/.test(String((err as { code?: unknown }).code))) throw err
      // A damaged file says nothing, so the last to record may have been the other.
      nothingBefore()
      rmSync(file, { force: true })
      rmSync(`${file}-journal`, { force: true })
      turn = open(file)
      turn.last = me
    }
    const { db, last } = turn
    try {
      if (last !== me && (last !== undefined || existsSync(path.join(dir, `${otherThan(me)}.json`)))) nothingBefore()
      db.prepare('INSERT INTO turn (one, recorded) VALUES (1, ?) ON CONFLICT (one) DO UPDATE SET recorded = excluded.recorded').run(me)
    } finally {
      db.close()
    }
    return release
  } catch (err) {
    release()
    throw err
  }
}
