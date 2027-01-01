// What the firm's pages share: the week they show, a person's row, and the words while there is nothing to show.
import { useEffect, type ReactNode } from 'react'
import type { FirmRead, SheetStatus } from '../../../../shared/firm.ts'
import { prepare } from '../../lib/firm.ts'
import { addDays, duration, firmWeek, workWeek } from '../../lib/format.ts'
import { TopbarControls } from '../../shell/Topbar.tsx'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { EmptyState } from '../../ui/status.tsx'

export interface FirmNav {
  // The Monday of the week shown; null is the latest.
  week: string | null
  // The person, client or timesheet that is open.
  open: string | null
}

/** The week of recorded work shown, and the week to ask for: null where the firm's own latest is the same, which is already prepared. */
export function shownWeek(week: string | null, timeZone: string) {
  const current = workWeek(timeZone)
  return { current, monday: week ?? current, asked: week ?? (current < firmWeek(timeZone) ? current : null) }
}

export const weekQuery = (week: string | null): Record<string, string> => (week ? { date: week } : {})
export const time = (seconds: number) => duration(seconds * 1000)

export const STATUS: Record<SheetStatus | 'missing', string> = { draft: 'Not sent', submitted: 'To review', approved: 'Approved', rejected: 'Sent back', missing: 'Not started' }

/** Steps a week at a time from the title bar, never past `current`. The week before is asked for ahead of the click. */
export function WeekControls({ read, current, timeZone, week, onWeek }: { read: FirmRead; current: string; timeZone?: string; week: string | null; onWeek: (week: string | null) => void }) {
  const shown = week ?? current
  const to = (monday: string) => onWeek(monday >= current ? null : monday)
  const ready = () => prepare(read, { date: addDays(shown, -7) })
  useEffect(() => {
    if (week) prepare(read, { date: addDays(week, -7) })
  }, [read, week])
  return (
    <TopbarControls
      left={
        <>
          <span className="firm-step" onPointerEnter={ready}>
            <IconButton icon="chevron-left" label="Previous week" onClick={() => to(addDays(shown, -7))} />
          </span>
          <button type="button" className="topbar-today" onClick={() => onWeek(null)}>
            {timeZone && current < firmWeek(timeZone) ? 'Last week' : 'This week'}
          </button>
          <IconButton icon="chevron-right" label="Next week" disabled={!week} onClick={() => to(addDays(shown, 7))} />
        </>
      }
    />
  )
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('')

export function Initials({ name, size = 28 }: { name: string; size?: number }) {
  return (
    <span className="app-icon firm-initials" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}>
      {initials(name)}
    </span>
  )
}

/** A person or client in a list: their time on the right, and a line under the name. */
export function FirmRow({ name, icon = <Initials name={name} />, seconds, note, waiting, selected, onClick, onNear }: { name: string; icon?: ReactNode; seconds: number | null; note: string; waiting?: boolean; selected: boolean; onClick: () => void; onNear?: () => void }) {
  return (
    <button type="button" className="app-row firm-row" aria-current={selected} onClick={onClick} onPointerEnter={onNear}>
      {icon}
      <span className="app-row-name">{name}</span>
      <span className="app-row-ms">{seconds !== null && time(seconds)}</span>
      <span className="firm-row-note">
        {waiting && <span className="firm-dot" />}
        {note}
      </span>
    </button>
  )
}

/** Before a page has arrived, or why it won't come. */
export function NotYet({ error, what, refetch }: { error: string | null; what: string; refetch: () => void }) {
  if (!error) return <EmptyState><span role="status" aria-label={`Loading ${what}`}><Icon name="spinner" className="spin" /></span></EmptyState>
  if (error === 'closed') return <EmptyState>You don’t have access to this anymore.</EmptyState>
  return <EmptyState action={<Button onClick={refetch}>Try again</Button>}>Couldn’t load {what}.</EmptyState>
}

/** A moment in the firm's own time zone, such as "Friday 6 PM". */
export function firmTime(ms: number, timeZone: string, withDate = false): string {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone, ...o }).format(ms)
  const at = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(ms).replace(':00', '')
  return `${part(withDate ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'long' })}, ${at}`
}
