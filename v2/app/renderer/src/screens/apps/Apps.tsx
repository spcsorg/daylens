import { useLayoutEffect, useRef, useState } from 'react'
import type { AppDetail, AppsView } from '../../../../shared/apps.ts'
import { useQuery } from '../../lib/api.ts'
import { addDays, dateKey, dayMonth, duration, hoursList, longDay, parseKey, plainDay, rangeTitle, shortDay, span, weekStart } from '../../lib/format.ts'
import { CalendarPicker } from '../../ui/CalendarPicker.tsx'
import { IconButton, Segmented } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { Popover } from '../../ui/overlays.tsx'
import { AppIcon, AppRow, RemoveDialog, SourceRow, type RemoveTarget } from '../../ui/records.tsx'
import { EmptyState } from '../../ui/status.tsx'
import './apps.css'

export interface AppsNav {
  date: string
  scope: 'day' | 'week'
  app: string | null
}

export function Apps({ nav, setNav, firstDay, onMark }: { nav: AppsNav; setNav: (n: AppsNav) => void; firstDay: string | null; onMark: (name: string) => void }) {
  const [picker, setPicker] = useState(false)
  const today = dateKey(new Date())
  const from = nav.scope === 'day' ? nav.date : weekStart(nav.date)
  const days = nav.scope === 'day' ? 1 : 7
  const { data } = useQuery({ q: 'apps', from, days }, { live: from <= today && addDays(from, days) > today })
  const view: AppsView | null = data && data.from === from && data.days === days ? data : null
  const selected = nav.app && view?.apps.some((a) => a.id === nav.app) ? nav.app : (view?.apps[0]?.id ?? null)
  useLayoutEffect(() => {
    if (view) onMark('apps_painted')
  }, [view, onMark])
  const step = (n: number) => setNav({ ...nav, date: addDays(from, n * days) > today ? today : addDays(from, n * days) })
  const prevDisabled = firstDay === null || from <= firstDay
  const nextDisabled = addDays(from, days) > today
  const live = from <= today && addDays(from, days) > today
  const title = nav.scope === 'day' ? longDay(from) : rangeTitle(from, addDays(from, 6))
  const when = nav.scope === 'day' ? dayMonth(from) : rangeTitle(from, addDays(from, 6))
  return (
    <>
      <div className="header">
        <h1 className="title grow">{title}</h1>
        <Segmented
          label="Show"
          value={nav.scope}
          options={[
            { value: 'day', label: 'Day' },
            { value: 'week', label: 'Week' },
          ]}
          onChange={(scope) => setNav({ ...nav, scope })}
        />
        <div className="apps-steps">
          <IconButton icon="chevron-left" label={nav.scope === 'day' ? 'Previous day' : 'Previous week'} disabled={prevDisabled} onClick={() => step(-1)} />
          <IconButton icon="chevron-right" label={nav.scope === 'day' ? 'Next day' : 'Next week'} disabled={nextDisabled} onClick={() => step(1)} />
        </div>
        <div className="apps-picker">
          <IconButton icon="calendar" label="Pick a day" onClick={() => setPicker((p) => !p)} />
          <Popover open={picker} onClose={() => setPicker(false)}>
            <CalendarPicker
              selected={nav.date}
              today={today}
              firstDay={firstDay}
              onPick={(d) => {
                setPicker(false)
                setNav({ ...nav, date: d })
              }}
            />
          </Popover>
        </div>
      </div>
      <div className="scroll">
        {view && view.apps.length > 0 && <p className="apps-total">{`${duration(view.total_ms)} recorded${nav.scope === 'week' && live ? ' so far' : ''}`}</p>}
        {view && nav.scope === 'week' && <WeekBars view={view} today={today} onDay={(date) => setNav({ ...nav, scope: 'day', date })} />}
        {view && view.apps.length === 0 && <EmptyState>{from === today ? 'Apps appear here as you use them.' : 'Nothing was recorded then.'}</EmptyState>}
        {view && view.apps.length > 0 && (
          <div className="apps-layout">
            <AppList view={view} scope={nav.scope} selected={selected} onSelect={(app) => setNav({ ...nav, app })} />
            {selected && <Detail key={`${selected}|${from}|${days}`} id={selected} from={from} days={days} when={when} live={live} />}
          </div>
        )}
      </div>
    </>
  )
}

/** The apps and their shares; the selection's highlight slides from row to row instead of jumping. */
function AppList({ view, scope, selected, onSelect }: { view: AppsView; scope: AppsNav['scope']; selected: string | null; onSelect: (app: string) => void }) {
  const list = useRef<HTMLDivElement>(null)
  const shown = useRef<{ selected: string | null; view: AppsView } | null>(null)
  const [mark, setMark] = useState<{ y: number; h: number; slides: boolean } | null>(null)
  useLayoutEffect(() => {
    // Only a new pick on the same list slides; a refresh or another day places the mark directly.
    const slides = shown.current !== null && shown.current.view === view && shown.current.selected !== selected
    shown.current = { selected, view }
    const on = list.current?.querySelector<HTMLElement>('[aria-current="true"]')
    setMark(on ? { y: on.offsetTop, h: on.offsetHeight, slides } : null)
  }, [selected, view])
  return (
    <div className="apps-list" ref={list}>
      {mark && <span className={`apps-list-mark${mark.slides ? ' slides' : ''}`} style={{ transform: `translateY(${mark.y}px)`, height: mark.h }} />}
      {view.apps.map((a) => (
        <AppRow key={a.id} app={a} share={a.ms / view.total_ms} detail={`${percent(a.ms / view.total_ms)} of the ${scope}`} selected={a.id === selected} onClick={() => onSelect(a.id)} />
      ))}
    </div>
  )
}

// "34%", "<1%" for a sliver and at most "99%" short of the whole, so a share never reads as nothing or everything.
function percent(share: number): string {
  return share < 0.01 ? '<1%' : `${Math.min(share < 1 ? 99 : 100, Math.round(share * 100))}%`
}

/** Time recorded each day of the week, each bar labeled; a day with time opens that day. */
function WeekBars({ view, today, onDay }: { view: AppsView; today: string; onDay: (date: string) => void }) {
  const max = Math.max(1, ...view.per_day.map((d) => d.total_ms))
  return (
    <div className="bars" aria-label="Time recorded each day">
      {view.per_day.map((d, i) => (
        <button type="button" className={`bar${d.date === today ? ' today' : ''}`} key={d.date} disabled={d.total_ms === 0} title={d.total_ms > 0 ? `Open ${longDay(d.date)}` : undefined} onClick={() => onDay(d.date)}>
          {d.total_ms > 0 ? (
            <>
              <span>{duration(d.total_ms)}</span>
              <span className="fill" style={{ height: `${Math.max(4, (d.total_ms / max) * 60)}px`, animationDelay: `${i * 30}ms` }} />
            </>
          ) : (
            <span className="none" />
          )}
          <span className="day">{shortDay(d.date).split(' ')[0]}</span>
        </button>
      ))}
    </div>
  )
}

/** The hours of the day the app was used in, on a strip from morning to evening, each labeled. */
function HourStrip({ hours }: { hours: number[] }) {
  const on = new Set(hours.map((h) => new Date(h).getHours()))
  const lo = Math.min(8, ...on)
  const hi = Math.max(17, ...on)
  return (
    <div className="app-strip" aria-label={`Used in the ${hoursList(hours)} ${hours.length === 1 ? 'hour' : 'hours'}`}>
      {Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((h) => (
        <span key={h} className={`app-strip-cell${on.has(h) ? ' on' : ''}`}>
          <span className="app-strip-mark" />
          {h % 12 || 12}
        </span>
      ))}
    </div>
  )
}

/** The app's time on each day of the week, each bar labeled with its day. */
function DayStrip({ from, perDay }: { from: string; perDay: AppDetail['per_day'] }) {
  const ms = new Map(perDay.map((p) => [p.date, p.ms]))
  const max = Math.max(1, ...perDay.map((p) => p.ms))
  return (
    <div className="app-days">
      {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((date) => (
        <span key={date} className="app-day" title={ms.get(date) ? `${duration(ms.get(date)!)} on ${plainDay(date)}` : undefined}>
          <span className="app-day-bar">
            <span style={{ height: `${ms.get(date) ? Math.max(6, (ms.get(date)! / max) * 100) : 0}%` }} />
          </span>
          {shortDay(date).slice(0, 1)}
        </span>
      ))}
    </div>
  )
}

function Detail({ id, from, days, when, live }: { id: string; from: string; days: number; when: string; live: boolean }) {
  const { data } = useQuery({ q: 'app', id, from, days }, { live })
  const [filter, setFilter] = useState('')
  const [remove, setRemove] = useState<RemoveTarget | null>(null)
  const d: AppDetail | null = data && data.app.id === id ? data : null
  if (!d) return <div className="app-detail" />
  const line =
    days === 1
      ? `${duration(d.app.ms)} on ${plainDay(from)}, ${d.hours.length > 4 ? `across ${d.hours.length} hours` : `in the ${hoursList(d.hours)} ${d.hours.length === 1 ? 'hour' : 'hours'}`}`
      : `${duration(d.app.ms)} this week: ${d.per_day.map((p) => `${duration(p.ms)} on ${plainDay(p.date)}`).join(', ')}`
  const lo = parseKey(from).getTime()
  const hi = parseKey(addDays(from, days)).getTime()
  const shown = filter ? d.sources.filter((s) => s.title.toLowerCase().includes(filter.toLowerCase()) || (s.url ?? '').toLowerCase().includes(filter.toLowerCase())) : d.sources
  const sub = (s: AppDetail['sources'][number]) =>
    days === 1 ? `${s.kind === 'page' ? 'Page' : `Window in ${d.app.name}`} · ${span(s.first_ms, s.last_ms)}` : `${s.kind === 'page' ? 'Page' : `Window in ${d.app.name}`} · ${[...new Set([dateKey(new Date(s.first_ms)), dateKey(new Date(s.last_ms))])].map((k) => shortDay(k)).join(' and ')}`
  return (
    <div className="app-detail">
      <div className="app-head">
        <span className="app-tile">
          <AppIcon id={d.app.id} name={d.app.name} size={32} />
        </span>
        <div className="grow">
          <h2 className="app-name">{d.app.name}</h2>
          <p className="app-line">{line}</p>
        </div>
        <IconButton
          icon="trash"
          label={`Remove ${d.app.name} from ${when}`}
          onClick={() =>
            setRemove({
              name: d.app.name,
              when,
              what: { kind: 'app', app_id: d.app.id, from_wall_ms: lo, to_wall_ms: hi },
              never: { match: 'app_id', value: d.app.id, label: d.app.name, text: `Never record ${d.app.name} again` },
            })
          }
        />
      </div>
      {days === 1 ? <HourStrip hours={d.hours} /> : <DayStrip from={from} perDay={d.per_day} />}
      {d.browser && d.sources.length > 0 && (
        <label className="apps-filter">
          <Icon name="search" />
          <input placeholder={`Search pages in ${d.app.name}`} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
      )}
      {d.sources.length > 0 ? (
        <div>
          {!d.browser && <h3 className="section-label">Windows</h3>}
          {shown.map((s) => (
            <SourceRow key={`${s.url ?? ''}|${s.title}`} s={s} date={from} sub={sub(s)} range={{ from: lo, to: hi, when }} />
          ))}
        </div>
      ) : (
        <p className="muted">{d.browser ? 'Daylens can’t see pages in this browser yet.' : 'This app had no window titles.'}</p>
      )}
      {remove && <RemoveDialog target={remove} onClose={() => setRemove(null)} />}
    </div>
  )
}
