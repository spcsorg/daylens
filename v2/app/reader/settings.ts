// Settings' reads: what is kept out, how long history is kept, and what was sent to AI.
import { DEFAULT_EXCLUSIONS } from '../../capture/defaults.ts'
import { DAY_MS } from '../../storage/rules.ts'
import type { AiSend, Exclusion, Previous, PrivacyView, SettingsQuery } from '../shared/settings.ts'
import type { Handlers, Reader } from './queries.ts'

function privacy(r: Reader): PrivacyView {
  // A default taken out and added back is stored as the person's own; it is still one of the defaults. Capture matches
  // without case, so a rule kept from V1 as com.apple.passwords is the default com.apple.Passwords.
  const exclusions = (r.db.prepare('SELECT match, value, label, is_default FROM exclusions ORDER BY id').all() as (Omit<Exclusion, 'is_default'> & { is_default: number })[]).map((e) => ({
    ...e,
    is_default: e.is_default === 1 || DEFAULT_EXCLUSIONS.some((d) => d.match === e.match && d.value.toLowerCase() === e.value.toLowerCase()),
  }))
  const row = r.db.prepare(`SELECT value FROM settings WHERE key = 'retention_days'`).get() as { value: string } | undefined
  const now = r.now()
  return { exclusions, retention_days: row ? (JSON.parse(row.value) as number | null) : null, seen_apps: r.appTotals(r.spans(now - 14 * DAY_MS, now)), defaults: [...DEFAULT_EXCLUSIONS] }
}

const SENT_ROWS = 50

export const settings: Handlers<SettingsQuery> = {
  has_previous: ({ record }) => !!record.db.prepare('SELECT 1 FROM previous_records WHERE start_ms >= ? LIMIT 1').get(record.cutoff() ?? Number.MIN_SAFE_INTEGER),
  previous: ({ record }, q) => record.db.prepare(`SELECT id, kind, title, start_ms, end_ms, generated FROM previous_records
    WHERE start_ms >= ? AND (?='' OR instr(lower(title || char(10) || body || char(10) || kind), lower(?)))
    ORDER BY start_ms DESC, id DESC LIMIT 41 OFFSET ?`).all(record.cutoff() ?? Number.MIN_SAFE_INTEGER,q.search, q.search, q.offset) as Omit<Previous, 'body'>[],
  previous_item: ({ record }, q) => record.db.prepare('SELECT id, kind, title, body, start_ms, end_ms, generated FROM previous_records WHERE id=? AND start_ms >= ?').get(q.id,record.cutoff() ?? Number.MIN_SAFE_INTEGER) as Previous | undefined ?? null,
  previous_edits: ({ record }, q) => record.db.prepare(`SELECT id, kind, title, body, start_ms, end_ms, generated FROM previous_records
    WHERE kind='Edit' AND start_ms >= ? AND start_ms < ? AND end_ms > ? AND (apps='[]' OR EXISTS (
      SELECT 1 FROM json_each(apps) a JOIN json_each(?) b ON a.value=b.value))
    ORDER BY start_ms`).all(record.cutoff() ?? Number.MIN_SAFE_INTEGER,q.end,q.start,JSON.stringify(q.apps)) as Previous[],
  privacy: ({ record }) => privacy(record),
  ai_sent: ({ record }) =>
    record.db
      .prepare(
        `SELECT s.id, s.kind, s.provider, s.at_wall_ms,
                CASE WHEN s.ref LIKE 'hour:%' THEN CAST(substr(s.ref, 6) AS INTEGER) END AS hour_start_wall_ms,
                coalesce(r.query, x.question) AS question, s.state
         FROM ai_sends s
         -- A deleted read's id can be taken by a later read, never an earlier one.
         LEFT JOIN assistant_reads r ON s.ref LIKE 'read:%' AND r.id = CAST(substr(s.ref, 6) AS INTEGER) AND (r.tool = 'ask' OR r.tool LIKE 'ask_followup%') AND r.at_wall_ms <= s.at_wall_ms
         LEFT JOIN chat_exchanges x ON s.ref LIKE 'chat:%' AND x.id = CAST(substr(s.ref, 6) AS INTEGER)
         ORDER BY s.at_wall_ms DESC, s.id DESC LIMIT ?`,
      )
      .all(SENT_ROWS) as AiSend[],
}
