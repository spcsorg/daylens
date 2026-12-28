// What personal Daylens left for Enterprise to keep private: apps and sites never to record. Another app wrote the file,
// so every rule is checked, and it can only add to what is excluded here.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import type { ExclusionRule } from './defaults.ts'

const MATCHES = ['app_id', 'exe', 'site']
const text = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 2048 && !v.includes('\0')

export function addCarried(file: string, storage: { addExclusion(rule: ExclusionRule): unknown; pause(until: null): unknown }): 'none' | 'added' | 'unreadable' {
  if (!existsSync(file)) return 'none'
  try {
    const { excluded } = JSON.parse(readFileSync(file, 'utf8')) as { excluded?: ExclusionRule[] }
    if (!Array.isArray(excluded) || excluded.length > 5000 || !excluded.every((r) => r && MATCHES.includes(r.match) && text(r.value) && text(r.label)))
      throw new Error('not exclusion rules')
    for (const { match, value, label } of excluded) storage.addExclusion({ match, value, label })
    rmSync(file, { force: true })
    return 'added'
  } catch {
    // Recording without them could record what the person keeps private.
    storage.pause(null)
    rmSync(file, { force: true })
    return 'unreadable'
  }
}
