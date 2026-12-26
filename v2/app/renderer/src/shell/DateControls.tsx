import { useState } from 'react'
import { addDays, addMonths, dateKey, monthOf, weekStart } from '../lib/format.ts'
import { CalendarPicker } from '../ui/CalendarPicker.tsx'
import { IconButton, Segmented } from '../ui/controls.tsx'
import { Popover } from '../ui/overlays.tsx'
import { TopbarControls } from './Topbar.tsx'

export type Scope = 'day' | 'week' | 'month'

const LABEL = { day: 'Day', week: 'Week', month: 'Month' }
const start = { day: (d: string) => d, week: weekStart, month: (d: string) => `${monthOf(d)}-01` }

/** Steps through days, weeks or months from the title bar, never past today or before the first recorded day. */
export function DateControls<S extends Scope>({ date, scope, scopes, firstDay, onChange }: { date: string; scope: S; scopes: S[]; firstDay: string | null; onChange: (date: string, scope: S) => void }) {
  const [picker, setPicker] = useState(false)
  const today = dateKey(new Date())
  const from = start[scope](date)
  const step = (n: number) => {
    const next = scope === 'day' ? addDays(from, n) : scope === 'week' ? addDays(from, 7 * n) : `${addMonths(monthOf(from), n)}-01`
    onChange(next > today ? today : next, scope)
  }
  return (
    <TopbarControls
      left={
        <>
          <IconButton icon="chevron-left" label={`Previous ${scope}`} disabled={firstDay === null || from <= start[scope](firstDay)} onClick={() => step(-1)} />
          <button type="button" className="topbar-today" onClick={() => onChange(today, scope)}>
            Today
          </button>
          <IconButton icon="chevron-right" label={`Next ${scope}`} disabled={from >= start[scope](today)} onClick={() => step(1)} />
        </>
      }
      right={
        <>
          <Segmented label="Show" value={scope} options={scopes.map((value) => ({ value, label: LABEL[value] }))} onChange={(s) => onChange(date, s)} />
          <div className="topbar-picker">
            <IconButton icon="calendar" label="Pick a day" expanded={picker} onClick={() => setPicker((p) => !p)} />
            <Popover open={picker} onClose={() => setPicker(false)}>
              <CalendarPicker
                selected={date}
                today={today}
                firstDay={firstDay}
                onPick={(d) => {
                  setPicker(false)
                  onChange(d, 'day' as S)
                }}
              />
            </Popover>
          </div>
        </>
      }
    />
  )
}
