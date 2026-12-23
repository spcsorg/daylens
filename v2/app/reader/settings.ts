// Settings' reads: what is kept out, how long history is kept, and what was sent to AI.
import { DEFAULT_EXCLUSIONS } from '../../capture/defaults.ts'
import { DAY_MS } from '../../storage/rules.ts'
import type { AiSend, Exclusion, PrivacyView, SettingsQuery } from '../shared/settings.ts'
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
