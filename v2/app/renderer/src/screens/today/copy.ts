// The words Enterprise Today and Week say when there is little to show.
import type { GapReason } from '../../../../shared/types.ts'

/** What an empty stretch of the day says before its length, as in "Asleep · 1h". */
export const AWAY_TEXT: Record<GapReason, string> = {
  asleep: 'Asleep',
  locked: 'Locked',
  idle: 'Away',
  paused: 'Paused',
  excluded: 'Kept out',
  not_running: 'Daylens wasn’t running',
  stopped: 'Daylens stopped',
  nothing: 'Nothing recorded',
}

export const EMPTY = {
  today: 'Nothing yet today.',
  day: 'Nothing on this day.',
  week: 'Nothing this week.',
}
