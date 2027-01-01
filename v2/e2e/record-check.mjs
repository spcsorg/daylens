// What a person has on this computer before an update, and whether every row and setting is still there after it.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

if (process.env.RUNNER_ENVIRONMENT !== 'github-hosted') throw Error('Hosted runner only')
const members = join(process.env.APPDATA, 'Daylens V2 Shell Enterprise', 'members')
const saved = join(process.env.RUNNER_TEMP, 'record-before.json')

function read() {
  const [member, ...others] = readdirSync(members)
  if (!member || others.length) throw Error('Expected one person on this computer')
  const dir = join(members, member)
  const db = new DatabaseSync(join(dir, 'daylens-v2.sqlite'), { readOnly: true })
  try {
    if (db.prepare('pragma quick_check').get().quick_check !== 'ok') throw Error('The record is damaged')
    const tables = {}
    for (const { name } of db.prepare("select name from sqlite_master where type = 'table' and sql not like '%virtual table%' and name not like 'sqlite_%' order by name").all()) {
      try {
        tables[name] = db.prepare(`select * from "${name}"`).all().map(row => Object.fromEntries(Object.entries(row).map(([key, v]) => [key, v instanceof Uint8Array ? createHash('sha256').update(v).digest('hex') : v])))
      } catch { continue }
    }
    const file = join(dir, 'shell.json')
    return { member, tables, settings: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {} }
  } finally { db.close() }
}
const now = read()
if (process.argv[2] === 'save') {
  if (!now.tables.observations?.length || !now.tables.capture_runs?.length) throw Error('Nothing recorded yet')
  writeFileSync(saved, JSON.stringify(now))
  console.log(`Before: ${now.tables.observations.length} observations, ${now.tables.capture_runs.length} runs, ${Object.keys(now.tables).length} tables; settings ${Object.keys(now.settings).join(', ')}`)
} else {
  const before = JSON.parse(readFileSync(saved, 'utf8'))
  if (before.member !== now.member) throw Error('This is another person’s record')
  let lost = 0
  for (const [name, rows] of Object.entries(before.tables)) {
    if (!rows.length) continue
    // A newer version may add columns; the ones that were there have to say the same.
    const same = row => JSON.stringify(Object.keys(rows[0]).map(key => row[key]))
    const after = new Set((now.tables[name] ?? []).map(same))
    const gone = rows.filter(row => !after.has(same(row))).length
    console.log(`${name}: ${rows.length} before, ${now.tables[name]?.length ?? 'no table'} after, ${rows.length - gone} exactly as they were`)
    // Which columns moved, never what they say.
    if (gone && 'id' in rows[0]) for (const row of rows.filter(row => !after.has(same(row)))) {
      const next = (now.tables[name] ?? []).find(other => other.id === row.id)
      console.log(`  ${name} ${rows.indexOf(row) + 1} of ${rows.length} ${next ? 'differs in ' + Object.keys(row).filter(key => JSON.stringify(row[key]) !== JSON.stringify(next[key])).map(key => key.endsWith('_ms') ? `${key} by ${((next[key] - row[key]) / 1000).toFixed(1)} seconds` : key).join(', ') : 'is no longer there'}`)
    }
    if (gone && ['observations', 'corrections', 'edits', 'timesheet_entries'].includes(name)) lost += gone
  }
  const changed = Object.keys(before.settings).filter(key => JSON.stringify(before.settings[key]) !== JSON.stringify(now.settings[key]))
  console.log(`Settings: ${Object.keys(before.settings).length} before; changed: ${changed.join(', ') || 'none'}; new: ${Object.keys(now.settings).filter(key => !(key in before.settings)).join(', ') || 'none'}`)
  if (lost) throw Error(lost + ' rows of the record are not as they were')
}
