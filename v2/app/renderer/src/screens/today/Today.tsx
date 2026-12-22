import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { MonthView, WeekView } from '../../../../shared/today.ts'
import type { DayView, GapReason, HourRow, RecordingView, ShellState } from '../../../../shared/types.ts'
import { act, useQuery } from '../../lib/api.ts'
import { addDays, addMonths, clock, dateKey, duration, factsTitle, hourLabel, longDay, monthOf, monthTitle, parseKey, rangeTitle, shortDay, span, weekStart } from '../../lib/format.ts'
import { ACCORDION, accordionFrames } from '../../ui/accordion.ts'
import { CalendarPicker } from '../../ui/CalendarPicker.tsx'
import { Button, IconButton, Segmented } from '../../ui/controls.tsx'
import { Fade } from '../../ui/Fade.tsx'
import { Popover, useToast } from '../../ui/overlays.tsx'
import { AppIcon, Hour, SourceRow, WeekBlock } from '../../ui/records.tsx'
import { EmptyState, errorText, recordingState, StatusNotice } from '../../ui/status.tsx'
import { EMPTY } from './copy.ts'
import { DayFolder, FolderShapes } from './DayFolder.tsx'
import { dayRows, historyLines, kindOf } from './rows.ts'
import { weekPieces, weekTotal, type Piece } from './weekSummary.ts'
import './today.css'

const ENTERPRISE = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'

const HOUR_MS = 3_600_000

export type Scope = 'day' | 'week' | 'month'

export interface TodayNav {
  date: string
  scope: Scope
  openHour: number | null
  // Set by each jump from elsewhere (Search), so jumping to the same hour again scrolls to it again.
  jump?: number
}

const GAP_TEXT: Record<GapReason, string> = {
  asleep: 'Your computer was asleep',
  locked: 'Your screen was locked',
  idle: 'Away from the computer',
  paused: 'Paused',
  excluded: 'Only apps you keep out were in use',
  not_running: 'Daylens wasn’t running',
  stopped: 'Daylens stopped recording',
  nothing: 'Nothing recorded',
}

function factsSummary(h: HourRow, stopped: boolean): string {
  if (h.current) return h.recorded_until_ms ? `Recorded until ${clock(h.recorded_until_ms)}.` : stopped ? 'Not recording.' : ''
  return h.facts.titles.slice(0, 2).join(', ')
}

export function Today({ nav, setNav, shell, rec, onMark }: { nav: TodayNav; setNav: (n: TodayNav) => void; shell: ShellState | null; rec: RecordingView | null; onMark: (name: string) => void }) {
  const [picker, setPicker] = useState(false)
  const today = dateKey(new Date())
  const { date, scope } = nav
  const first = rec?.first_day ?? null
  const step = (n: number) => {
    const next = scope === 'day' ? addDays(date, n) : scope === 'week' ? addDays(weekStart(date), 7 * n) : `${addMonths(monthOf(date), n)}-01`
    setNav({ date: next > today ? today : next, scope, openHour: null })
  }
  const prevDisabled = first === null || (scope === 'day' ? date <= first : scope === 'week' ? weekStart(date) <= first : monthOf(date) <= monthOf(first))
  const nextDisabled = scope === 'day' ? date >= today : scope === 'week' ? weekStart(date) >= weekStart(today) : monthOf(date) >= monthOf(today)
  const ws = weekStart(date)
  const title = scope === 'day' ? longDay(date) : scope === 'week' ? rangeTitle(ws, addDays(ws, 6)) : monthTitle(monthOf(date))
  const unit = scope === 'day' ? 'day' : scope
  return (
    <>
      <div className="header">
        <h1 className="title grow">{title}</h1>
        <Segmented
          label="Show"
          value={scope}
          options={[
            { value: 'day', label: 'Day' },
            { value: 'week', label: 'Week' },
            { value: 'month', label: 'Month' },
          ]}
          onChange={(s) => setNav({ date, scope: s, openHour: null })}
        />
        <div className="today-steps">
          <IconButton icon="chevron-left" label={`Previous ${unit}`} disabled={prevDisabled} onClick={() => step(-1)} />
          <IconButton icon="chevron-right" label={`Next ${unit}`} disabled={nextDisabled} onClick={() => step(1)} />
        </div>
        <div className="today-picker">
          <IconButton icon="calendar" label="Pick a day" onClick={() => setPicker((p) => !p)} />
          <Popover open={picker} onClose={() => setPicker(false)}>
            <CalendarPicker
              selected={date}
              today={today}
              firstDay={first}
              onPick={(d) => {
                setPicker(false)
                setNav({ date: d, scope, openHour: null })
              }}
            />
          </Popover>
        </div>
      </div>
      <div className="today-notice">
        <StatusNotice shell={shell} rec={rec} />
      </div>
      {scope === 'day' && <DayList key={nav.date} nav={nav} setNav={setNav} stopped={recordingState(shell, rec) === 'stopped'} onMark={onMark} />}
      {scope === 'week' && <WeekGrid start={ws} setNav={setNav} onMark={onMark} />}
      {scope === 'month' && <MonthGrid month={monthOf(date)} setNav={setNav} onMark={onMark} />}
    </>
  )
}

function DayList({ nav, setNav, stopped, onMark }: { nav: TodayNav; setNav: (n: TodayNav) => void; stopped: boolean; onMark: (name: string) => void }) {
  const { data } = useQuery({ q: 'day', date: nav.date }, { live: true })
  const scroller = useRef<HTMLDivElement>(null)
  const scrolledFor = useRef<string | null>(null)
  const day = data && data.date === nav.date ? data : null
  useLayoutEffect(() => {
    if (!day) return
    onMark('day_painted')
    const target = `${day.date}|${nav.openHour}|${nav.jump ?? ''}`
    if (scrolledFor.current === target) return
    scrolledFor.current = target
    scroller.current?.querySelector<HTMLElement>(nav.openHour !== null ? `[data-hour="${nav.openHour}"]` : '[data-current="true"]')?.scrollIntoView({ block: nav.openHour !== null ? 'nearest' : 'center' })
  }, [day, nav.openHour, nav.jump, onMark])
  return (
    <div className="scroll today-day" ref={scroller}>
      {day && day.date === day.today && <LeftOff today={day.today} />}
      {day && day.hours.length === 0 && <EmptyState>{day.date === day.today ? 'Hours appear here as you work.' : 'Nothing was recorded on this day.'}</EmptyState>}
      {day &&
        dayRows(day.hours).map((r) =>
          r.kind === 'gap' ? (
            <Hour key={r.start_ms} start={r.start_ms} time={r.end_ms - r.start_ms <= HOUR_MS ? undefined : r.current ? `${hourLabel(r.start_ms)}–now` : span(r.start_ms, r.end_ms)} kind="gap" title={GAP_TEXT[r.reason]} />
          ) : (
            <HourItem
              key={r.h.start_ms}
              h={r.h}
              day={day}
              stopped={stopped}
              open={nav.openHour === r.h.start_ms}
              onToggle={() => setNav({ ...nav, openHour: nav.openHour === r.h.start_ms ? null : r.h.start_ms })}
              onMark={onMark}
            />
          ),
        )}
    </div>
  )
}

function LeftOff({ today }: { today: string }) {
  const { data } = useQuery({ q: 'left_off' }, { live: true })
  if (!data || data.length === 0) return null
  const at = (ms: number) => {
    const date = dateKey(new Date(ms))
    return date === today ? clock(ms) : date === addDays(today, -1) ? `Yesterday ${clock(ms)}` : `${shortDay(date)}, ${clock(ms)}`
  }
  return (
    <section className="left-off">
      <h2 className="left-off-title">Where you left off</h2>
      {data.map((s) => (
        <SourceRow key={`${s.app.id}|${s.url ?? ''}|${s.title}`} s={s} date={dateKey(new Date(s.last_ms - 1))} sub={`${s.site ?? s.app.name} · ${at(s.last_ms)}`} />
      ))}
    </section>
  )
}

function HourItem({ h, day, stopped, open, onToggle, onMark }: { h: HourRow; day: DayView; stopped: boolean; open: boolean; onToggle: () => void; onMark: (name: string) => void }) {
  // A closing hour keeps what's in it until it has folded away.
  const [closing, setClosing] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    setClosing(!open)
  }
  const kind = kindOf(h)
  const history = kind === 'filled' ? historyLines(h) : null
  const note = [history?.where, h.edited ? 'Edited' : null].filter(Boolean).join(' · ') || null
  const title = h.title ?? history?.title ?? (factsTitle(h) || 'No apps recorded')
  // Open, the hour and what's in it are one sheet pulled out of the day. The wrapper stays either way, so the hour keeps its focus.
  return (
    <div className={open ? 'hour-item hour-sheet' : closing ? 'hour-item hour-sheet closing' : 'hour-item'}>
      <Hour
        start={h.start_ms}
        kind={kind}
        current={h.current}
        title={title}
        summary={h.summary ?? (history ? history.summary : factsSummary(h, stopped))}
        apps={h.facts.apps}
        note={note}
        open={open}
        onToggle={onToggle}
      />
      {(open || closing) && <HourOpen start={h.start_ms} day={day} history={h.from_history} title={title} summary={h.summary ?? ''} onMark={onMark} fold={open ? 'open' : 'close'} onClosed={() => setClosing(false)} />}
    </div>
  )
}

type Draft = { title: string; summary: string; originalTitle: string; originalSummary: string }

/** Editing an hour's title and summary, with Undo: the same in the day's list and in the hour card. `from` is the hour's
 *  block, where the saved toast rises from; `onClose` runs when the editor closes. */
export function useHourEdit(start: number, from: () => Element | null | undefined, onClose?: () => void) {
  const [edit, setEdit] = useState<Draft | null>(null)
  // The generated text can change while the editor is open. Only submit changes to the original draft.
  const changedTitle = edit && edit.title.trim() !== edit.originalTitle.trim() ? edit.title : undefined
  const changedSummary = edit && edit.summary.trim() !== edit.originalSummary.trim() ? edit.summary : undefined
  const unchanged = changedTitle === undefined && changedSummary === undefined
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const close = () => {
    setEdit(null)
    onClose?.()
  }
  const undo = async (editId: number) => {
    setBusy(true)
    try {
      const r = await act({ a: 'undo_hour_edit', start_ms: start, edit_id: editId })
      toast(r.ok ? { text: 'Edit undone' } : { text: errorText(r.error), error: true })
    } catch {
      toast({ text: 'Couldn’t undo the edit. Try again.', error: true })
    } finally {
      setBusy(false)
    }
  }
  const save = async () => {
    if (!edit || unchanged) return
    setBusy(true)
    try {
      const r = await act({ a: 'edit_hour', start_ms: start, title: changedTitle, summary: changedSummary })
      if (!r.ok) return toast({ text: errorText(r.error), error: true })
      const id = (r.result as { edit_id: number }).edit_id
      close()
      toast({ text: 'Hour updated', action: { label: 'Undo', run: () => void undo(id) }, from: from() })
    } catch {
      toast({ text: 'Couldn’t save the hour. Try again.', error: true })
    } finally {
      setBusy(false)
    }
  }
  const open = (title: string, summary: string) => setEdit({ title, summary, originalTitle: title, originalSummary: summary })
  return { edit, setEdit, busy, unchanged, open, close, save, undo }
}

export function HourEditor({ e }: { e: ReturnType<typeof useHourEdit> }) {
  const { edit, setEdit, busy, unchanged } = e
  if (!edit) return null
  return (
    <form className="hour-editor" onSubmit={(ev) => { ev.preventDefault(); void e.save() }}>
      <label>What were you doing?<input autoFocus value={edit.title} maxLength={200} disabled={busy} onChange={(ev) => setEdit({ ...edit, title: ev.target.value })} /></label>
      <label>Anything to add?<textarea value={edit.summary} maxLength={512} rows={2} disabled={busy} onChange={(ev) => setEdit({ ...edit, summary: ev.target.value })} /></label>
      <div className="hour-edit-actions">
        <Button type="submit" kind="primary" loading={busy} disabled={unchanged || !edit.title.trim()}>Save</Button>
        <Button disabled={busy} onClick={e.close}>Cancel</Button>
      </div>
    </form>
  )
}

/** What's in an hour, opening and closing as an accordion in the day's list. */
function HourOpen({ start, day, history, title, summary, onMark, fold, onClosed }: { start: number; day: DayView; history: boolean; title: string; summary: string; onMark: (name: string) => void; fold: 'open' | 'close'; onClosed: () => void }) {
  const { data } = useQuery({ q: 'hour', start_ms: start }, { live: true })
  const root = useRef<HTMLDivElement>(null)
  const block = () => root.current?.parentElement?.querySelector('.hour')
  const editor = useHourEdit(start, block, () => requestAnimationFrame(() => block()?.scrollIntoView({ block: 'start' })))
  const { edit, busy } = editor
  const detail = data && data.start_ms === start ? data : null
  useLayoutEffect(() => {
    if (detail) onMark('hour_painted')
  }, [detail, onMark])
  const shown = !!detail
  useLayoutEffect(() => {
    const el = root.current
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!el || !shown || (still && fold === 'close')) return void (fold === 'close' && onClosed())
    el.style.overflow = 'hidden'
    const a = el.animate(accordionFrames(el.offsetHeight, parseFloat(getComputedStyle(el).paddingBottom), fold === 'open', still), { duration: still ? ACCORDION.ms / 2 : ACCORDION.ms, easing: ACCORDION.easing, fill: fold === 'close' ? 'forwards' : 'none' })
    void a.finished.then(() => (fold === 'close' ? onClosed() : (el.style.overflow = '')), () => {})
    return () => {
      a.cancel()
      el.style.overflow = ''
    }
  }, [fold, shown])
  if (!detail) return <div className="hour-open" />
  return (
    <div className="hour-open" ref={root}>
      {edit ? (
        <HourEditor e={editor} />
      ) : (
        <div className="hour-edit-actions">
          <Button onClick={() => editor.open(title, summary)}>Edit</Button>
          {detail.edit_id !== null && <Button kind="quiet" loading={busy} onClick={() => void editor.undo(detail.edit_id!)}>Undo edit</Button>}
        </div>
      )}
      {history && <p className="hour-open-why">The times are when each page was opened; how long it stayed open isn’t known.</p>}
      {!edit && detail.detail && <p>{detail.detail}</p>}
      {detail.sources.length > 0 ? (
        <div>
          {detail.sources.map((s) => (
            <SourceRow key={`${s.app.id}|${s.url ?? ''}|${s.title}`} s={s} date={day.date} />
          ))}
        </div>
      ) : (
        <p className="muted">Nothing left in this hour.</p>
      )}
    </div>
  )
}

function ByApp({ apps }: { apps: { id: string; name: string; ms: number }[] }) {
  if (apps.length === 0) return null
  return (
    <div className="totals">
      <h2 className="section-label">Time by app</h2>
      {apps.map((a) => (
        <div className="total-row" key={a.id}>
          <AppIcon id={a.id} name={a.name} size={16} />
          <span className="grow">{a.name}</span>
          <span className="ms">{duration(a.ms)}</span>
        </div>
      ))}
    </div>
  )
}

/** The week. With `onOpenHour` a block opens its hour in place (Enterprise's hour card); without, it goes to its day. */
export function WeekGrid({ start, setNav, onMark, onTotal, openHour, onOpenHour }: { start: string; setNav: (n: TodayNav) => void; onMark: (name: string) => void; onTotal?: (ms: number | null) => void; openHour?: number | null; onOpenHour?: (start: number) => void }) {
  const { data } = useQuery({ q: 'week', start }, { live: true })
  const week: WeekView | null = data && data.start === start ? data : null
  useLayoutEffect(() => {
    if (week) onMark('week_painted')
    onTotal?.(week ? weekTotal(week) : null)
  }, [week, onMark, onTotal])
  if (!week) return <div className="scroll" />
  const hours = week.days.flatMap((d) => d.blocks.map((b) => new Date(b.start_ms).getHours()))
  if (hours.length === 0)
    return (
      <div className="scroll">
        {start <= week.today && <EmptyState>{EMPTY.week}</EmptyState>}
      </div>
    )
  const lo = Math.min(...hours)
  const hi = Math.max(...hours)
  const rows = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
  return (
    <div className="scroll">
      <div className="week" style={{ '--days': week.days.map((d) => (d.total_ms ? 'minmax(0, 1fr)' : '72px')).join(' ') } as CSSProperties}>
        <span />
        {week.days.map((d) => (
          <button key={d.date} className={`week-head${d.date === week.today ? ' today' : ''}`} disabled={d.date > week.today} onClick={() => setNav({ date: d.date, scope: 'day', openHour: null })}>
            {shortDay(d.date).split(' ')[0]}
            <span className="n">{parseKey(d.date).getDate()}</span>
            <span className="faint">{d.total_ms ? duration(d.total_ms) : '\u00a0'}</span>
          </button>
        ))}
        {rows.map((h) => (
          <WeekRow key={h} hour={h} week={week} setNav={setNav} openHour={openHour} onOpenHour={onOpenHour} />
        ))}
      </div>
      {ENTERPRISE ? <ByWork pieces={weekPieces(week)} /> : <ByApp apps={week.apps} />}
    </div>
  )
}

function ByWork({ pieces }: { pieces: Piece[] }) {
  if (pieces.length === 0) return null
  const top = pieces[0]!.ms
  return (
    <div className="totals by-work">
      <h2 className="section-label">Time by piece of work</h2>
      {pieces.map((p) => (
        <div className="total-row" key={p.title}>
          <span className="grow">
            <Fade className="total-title">{p.title}</Fade>
            <span className="total-bar" style={{ width: `${(p.ms / top) * 100}%` }} />
          </span>
          <span className="ms">{duration(p.ms)}</span>
        </div>
      ))}
    </div>
  )
}

function WeekRow({ hour, week, setNav, openHour, onOpenHour }: { hour: number; week: WeekView; setNav: (n: TodayNav) => void; openHour?: number | null; onOpenHour?: (start: number) => void }) {
  return (
    <>
      <div className="week-hour">{hourLabel(new Date(2000, 0, 1, hour).getTime())}</div>
      {week.days.map((d) => {
        const b = d.blocks.find((x) => new Date(x.start_ms).getHours() === hour)
        return (
          <div className="week-cell" key={d.date}>
            {b && (
              <WeekBlock
                title={b.title}
                length={ENTERPRISE && b.ms > 0 ? duration(b.ms) : undefined}
                call={ENTERPRISE && b.call}
                current={d.date === week.today && hour === new Date().getHours()}
                start={onOpenHour && b.start_ms}
                open={onOpenHour && openHour === b.start_ms}
                onClick={() => (onOpenHour ? onOpenHour(b.start_ms) : setNav({ date: d.date, scope: 'day', openHour: b.start_ms }))}
              />
            )}
          </div>
        )
      })}
    </>
  )
}

function MonthGrid({ month, setNav, onMark }: { month: string; setNav: (n: TodayNav) => void; onMark: (name: string) => void }) {
  const { data } = useQuery({ q: 'month', month }, { live: true })
  const view: MonthView | null = data && data.month === month ? data : null
  useEffect(() => {
    if (view) onMark('month_painted')
  }, [view, onMark])
  if (!view) return <div className="scroll" />
  const lead = (parseKey(`${month}-01`).getDay() + 6) % 7
  return (
    <div className="scroll">
      <div className="month-frame">
        <FolderShapes />
        <div className="month-head">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
            <span key={d} className="month-dow">
              {d}
            </span>
          ))}
        </div>
        <div className="month">
          {Array.from({ length: lead }, (_, i) => (
            <div key={`e${i}`} className="month-day" />
          ))}
          {view.days.map((d) => (
            <div key={d.date} className="month-day">
              {d.pieces.length > 0 ? (
                <DayFolder date={d.date} isToday={d.date === view.today} total={d.total_ms} pieces={d.pieces} onDay={() => setNav({ date: d.date, scope: 'day', openHour: null })} onHour={(start) => setNav({ date: d.date, scope: 'day', openHour: start })} />
              ) : (
                <button type="button" className={`month-plain${d.date === view.today ? ' today' : ''}`} disabled={d.date > view.today} onClick={() => setNav({ date: d.date, scope: 'day', openHour: null })}>
                  {parseKey(d.date).getDate()}
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
      <ByApp apps={view.apps} />
    </div>
  )
}
