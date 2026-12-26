import type Database from 'better-sqlite3'
import type { Tombstone } from './rules.ts'

export function deletePrevious(db: Database.Database, t: Omit<Tombstone, 'id' | 'state'>, everything: boolean) {
  const start = everything ? null : t.from_wall_ms
  const end = everything ? null : t.to_wall_ms
  const names = new Set<string>()
  if (t.app_id) {
    names.add(t.app_id)
    const apps = db.prepare('SELECT DISTINCT app_name FROM observations WHERE app_id = ? COLLATE NOCASE').pluck().all(t.app_id)
    for (const name of apps) if (typeof name === 'string' && name) names.add(name)
  }
  if (t.site) names.add(t.site)
  const from = start ?? Number.MIN_SAFE_INTEGER
  const to = end ?? Number.MAX_SAFE_INTEGER
  for (const name of names.size ? names : [null]) {
    const affected = db
      .prepare(
        `SELECT DISTINCT e.chat_id FROM chat_exchanges e JOIN chats c ON c.id=e.chat_id
      WHERE v1_role IS NOT NULL AND asked_wall_ms >= ? AND asked_wall_ms < ?
        AND (? IS NULL OR instr(lower(coalesce(c.title,'')||char(10)||question||char(10)||coalesce(answer,'')), lower(?)))
    `,
      )
      .pluck()
      .all(from, to, name, name)
    if (affected.length) {
      const ids = JSON.stringify(affected)
      db.prepare('DELETE FROM previous_records WHERE chat_id IN (SELECT value FROM json_each(?))').run(ids)
      db.prepare('DELETE FROM chat_exchanges WHERE v1_role IS NOT NULL AND chat_id IN (SELECT value FROM json_each(?))').run(ids)
      db.prepare('UPDATE chats SET title=NULL WHERE id IN (SELECT value FROM json_each(?))').run(ids)
    }
    db.prepare(
      `DELETE FROM previous_records WHERE start_ms < ? AND end_ms > ?
      AND (? IS NULL OR instr(lower(title||char(10)||body||char(10)||apps), lower(?)))`,
    ).run(to, from, name, name)
  }
}
