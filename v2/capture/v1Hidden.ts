import type Database from 'better-sqlite3'
import { addressHost } from './address.ts'

type Span = { from: number; to: number; app?: string; name?: string; site?: string }
const lower = (s: string | null) => s?.trim().toLowerCase()

export function hiddenEvidence(src: Database.Database) {
  const tables = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all())
  const spans: Span[] = []
  const blocks = new Set<string>()
  let damaged = 0
  if (tables.has('timeline_block_reviews')) {
    const times = tables.has('timeline_blocks') && src.prepare('SELECT start_time AS startTime,end_time AS endTime FROM timeline_blocks WHERE id=?')
    for (const row of src.prepare("SELECT * FROM timeline_block_reviews WHERE review_state='ignored'").iterate() as Iterable<{block_id: string; original_block_json: string; date?: string}>) {
      blocks.add(row.block_id)
      let original
      try {
        original = JSON.parse(row.original_block_json)
      } catch {
        original = null
      }
      const valid = (b: { startTime: number; endTime: number } | undefined) => b && Number.isSafeInteger(b.startTime) && Number.isSafeInteger(b.endTime) && b.startTime < b.endTime
      const block = valid(original) ? original : times && times.get(row.block_id)
      if (valid(block)) {
        spans.push({ from: block.startTime, to: block.endTime })
      } else {
        damaged++
        const day = new Date(`${row.date}T00:00:00`)
        if (!Number.isFinite(day.getTime())) throw new Error('unreadable hidden date')
        spans.push({ from: day.getTime(), to: day.setDate(day.getDate() + 1) })
      }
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
  function matches(s: Span, id: string | null, name: string | null, url: string | null, domain?: string) {
    if (s.site) return [domain, url && addressHost(url)].some(host => host && (lower(host) === s.site || lower(host)?.endsWith('.' + s.site)))
    if (s.app || s.name) return !!((s.app && s.app === lower(id)) || (s.name && s.name === lower(name)))
    return true
  }
  return {
    blocks,
    damaged,
    any: spans.length > 0,
    cut(from: number, to: number, id: string | null, name: string | null) {
      for (const s of spans) {
        if (s.from > from && s.from < to && matches(s, id, name, null)) to = s.from
      }
      return to
    },
    overlaps(from: number, to: number) {
      return spans.some(s => s.from < to && s.to > from)
    },
    hidden(from: number, to: number, id: string | null, name: string | null, url: string | null, domain?: string) {
      return spans.some(s => {
        if (s.from >= Math.max(from + 1, to) || s.to <= from) return false
        return matches(s, id, name, url, domain)
      })
    },
  }
}
