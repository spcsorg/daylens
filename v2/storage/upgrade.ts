import Database from 'better-sqlite3'
import { chmodSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'

export function verifyDatabase(db: Database.Database): void {
  if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('database verification failed')
}

export function clearUpgradeCopies(dir: string): void {
  const stagingName = /^\.upgrade-[A-Za-z0-9]{6}$/
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !stagingName.test(entry.name)) continue
    const staging = path.join(dir, entry.name)
    const files = readdirSync(staging, { withFileTypes: true })
    if (files.every(f => {
      // Migrating a private copy can leave one more snapshot inside it.
      if (f.isDirectory() && stagingName.test(f.name))
        return readdirSync(path.join(staging, f.name), { withFileTypes: true }).every(child => child.isFile() && /^before\.sqlite(?:-wal|-shm|-journal)?$/.test(child.name))
      return f.isFile() && /^(?:(?:before|history|daylens-v2)\.sqlite(?:-wal|-shm|-journal)?|capture-writer\.lock(?:-journal)?|config\.json|result-\d+)$/.test(f.name)
    })) rmSync(staging, { recursive: true })
  }
}

export function checkedUpgrade<T>(db: Database.Database, change: () => T, commit: (write: () => T) => T = write => db.transaction(write).immediate()): T {
  if (db.memory) return db.transaction(change).immediate()
  const staging = mkdtempSync(path.join(path.dirname(db.name), '.upgrade-'))
  try {
    const file = path.join(staging, 'before.sqlite')
    db.prepare('VACUUM INTO ?').run(file)
    if (process.platform !== 'win32') chmodSync(file, 0o600)
    const backup = new Database(file, { readonly: true, fileMustExist: true })
    try {
      verifyDatabase(backup)
    } finally {
      backup.close()
    }
    return commit(() => {
      const result = change()
      verifyDatabase(db)
      return result
    })
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
