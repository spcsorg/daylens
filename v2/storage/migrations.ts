// Named, idempotent migrations. Each one is a single logical change, recorded by name once applied, and checks
// the schema before altering it, so branches that add their own migrations merge without number collisions.
import type Database from 'better-sqlite3'
import { checkedUpgrade } from './upgrade.ts'

export interface Migration {
  name: string
  up: (db: Database.Database) => void
}

export function hasColumn(db: Database.Database, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column)
}

export function applyMigrations(db: Database.Database, migrations: readonly Migration[], now: () => number = Date.now): string[] {
  const exists = db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='migrations'`).get()
  const done = new Set(exists ? db.prepare('SELECT name FROM migrations').pluck().all() : [])
  const pending = migrations.filter(m => !done.has(m.name))
  if (!pending.length) return []
  return checkedUpgrade(db, () => {
    db.exec('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied_wall_ms INTEGER NOT NULL)')
    for (const m of pending) {
      m.up(db)
      db.prepare('INSERT INTO migrations (name, applied_wall_ms) VALUES (?, ?)').run(m.name, now())
    }
    return pending.map(m => m.name)
  })
}
