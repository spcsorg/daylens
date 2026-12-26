import type Database from 'better-sqlite3'
import { addressHost } from './address.ts'

type Span = { from: number; to: number; app?: string; name?: string; site?: string }
const lower = (s: string | null) => s?.trim().toLowerCase()

export function hiddenEvidence(src: Database.Database) {
  const tables = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all())
  const spans: Span[] = []
  const blocks = new Set<string>()
  if (tables.has('timeline_block_reviews')) {
    const times = tables.has('timeline_blocks') && src.prepare('SELECT start_time AS startTime,end_time AS endTime FROM timeline_blocks WHERE id=?')
    for (const row of src.prepare("SELECT block_id,original_block_json FROM timeline_block_reviews WHERE review_state='ignored'").iterate() as Iterable<{block_id: string; original_block_json: string}>) {
      blocks.add(row.block_id)
      let original
      try {
        original = JSON.parse(row.original_block_json)
      } catch {
        original = null
      }
      const block = original?.startTime != null && original?.endTime != null ? original : times && times.get(row.block_id)
      spans.push({ from: block?.startTime, to: block?.endTime })
    }
  }
  if (tables.has('evidence_exclusions')) {
    const rows = src.prepare('SELECT span_start_ms AS start, span_end_ms AS end, kind, bundle_id, app_name, domain FROM evidence_exclusions')
    for (const row of rows.iterate() as Iterable<{start: number; end: number; kind: string; bundle_id: string | null; app_name: string | null; domain: string | null}>) {
      const { start: from, end: to } = row
      spans.push(row.kind === 'app' ? { from, to, app: lower(row.bundle_id), name: lower(row.app_name) } : { from, to, site: lower(row.domain) })
    }
  }
  for (const { from, to } of spans) {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from) throw new Error('unreadable hidden time')
  }
  return {
    blocks,
    any: spans.length > 0,
    overlaps(from: number, to: number) {
      return spans.some(s => s.from < to && s.to > from)
    },
    hidden(from: number, to: number, id: string | null, name: string | null, url: string | null, domain?: string) {
      return spans.some(s => {
        if (s.from >= Math.max(from + 1, to) || s.to <= from) return false
        if (s.site) return [domain, url && addressHost(url)].some(host => host && (lower(host) === s.site || lower(host)?.endsWith('.' + s.site)))
        if (s.app || s.name) return !!((s.app && s.app === lower(id)) || (s.name && s.name === lower(name)))
        return true
      })
    },
  }
}
