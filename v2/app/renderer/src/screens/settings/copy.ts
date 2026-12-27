// What Settings says on its rows.
import { quoted } from '../../../../../storage/assistantRequests.ts'
import type { ReadEntry } from '../../../../shared/assistants.ts'
import { dateKey, plainDay, rangeTitle, span } from '../../lib/format.ts'

export const WHAT_GOES_TO_AI = 'Your question and relevant activity, including agent conversations when needed. Follow-ups include the earlier chat. Hour summaries use that hour’s apps, window and page titles.'

// Open at login while macOS has it switched off in Login Items.
export const LOGIN_ITEM_OFF = 'Off in System Settings'

function days(r: ReadEntry): string {
  const from = dateKey(new Date(r.from_wall_ms))
  const to = dateKey(new Date(r.to_wall_ms - 1))
  return from === to ? plainDay(from) : rangeTitle(from, to)
}

export function readText(r: ReadEntry): string {
  switch (r.tool) {
    case 'search':
      return `Searched for ${quoted(r.query ?? '')}`
    case 'ask_followup_questions':
      return `Sent your earlier questions to make sense of ${quoted(r.query ?? '')}`
    case 'ask_followup':
      return `Sent your earlier questions and answers to make sense of ${quoted(r.query ?? '')}`
    case 'get_hour':
      return `Read ${plainDay(dateKey(new Date(r.from_wall_ms)))}, ${span(r.from_wall_ms, r.to_wall_ms)}`
    case 'search_sessions':
    case 'read_session':
      return 'Read agent conversations'
    case 'get_agent_work':
      return `Read agent work, ${days(r)}`
    case 'get_apps':
      return `Read time per app, ${days(r)}`
    case 'get_status':
      return 'Read recording status'
    default:
      return `Read ${days(r)}`
  }
}
