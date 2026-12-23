import { useLayoutEffect, useRef, useState } from 'react'
import type { PlaceDetail, PlacesView } from '../../../../shared/apps.ts'
import { siteKey, siteName } from '../../../../shared/sites.ts'
import type { Source } from '../../../../shared/types.ts'
import { useQuery } from '../../lib/api.ts'
import { addDays, clock, dateKey, dayMonth, duration, hoursList, longDay, parseKey, rangeTitle, shortDay, span, weekStart } from '../../lib/format.ts'
import { DateControls } from '../../shell/DateControls.tsx'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { AppIcon, OpensTo, PlaceIcon, PlaceRow, RemoveDialog, SiteIcon, SourceRow, type RemoveTarget } from '../../ui/records.tsx'
import { EmptyState } from '../../ui/status.tsx'
import './apps.css'

export interface AppsNav {
  date: string
  scope: 'day' | 'week'
  // The site or app that is open.
  app: string | null
}

export function Apps({ nav, setNav, firstDay, onMark }: { nav: AppsNav; setNav: (n: AppsNav) => void; firstDay: string | null; onMark: (name: string) => void }) {
  const today = dateKey(new Date())
  const from = nav.scope === 'day' ? nav.date : weekStart(nav.date)
  const days = nav.scope === 'day' ? 1 : 7
  const live = from <= today && addDays(from, days) > today
  const { data, error, refetch } = useQuery({ q: 'apps', from, days }, { live })
  const view: PlacesView | null = data && data.from === from && data.days === days ? data : null
  const selected = nav.app && view?.places.some((p) => p.id === nav.app) ? nav.app : (view?.places[0]?.id ?? null)
  useLayoutEffect(() => {
    if (view) onMark('apps_painted')
  }, [view, onMark])
  const title = nav.scope === 'day' ? longDay(from) : rangeTitle(from, addDays(from, 6))
  const when = nav.scope === 'day' ? dayMonth(from) : rangeTitle(from, addDays(from, 6))
  return (
    <>
      <DateControls date={nav.date} scope={nav.scope} scopes={['day', 'week']} firstDay={firstDay} onChange={(date, scope) => setNav({ ...nav, date, scope })} />
      <div className="header">
        <h1 className="title grow">{title}</h1>
        {view && view.places.length > 0 && <p className="apps-total">{duration(view.total_ms)}</p>}
      </div>
      <div className="apps">
        {error && !view && <EmptyState action={<Button onClick={refetch}>Try again</Button>}>Couldn’t load your apps.</EmptyState>}
        {view && nav.scope === 'week' && <WeekBars view={view} today={today} onDay={(date) => setNav({ ...nav, scope: 'day', date })} />}
        {view && view.places.length === 0 && <EmptyState>{live ? 'Nothing recorded yet.' : 'Nothing recorded.'}</EmptyState>}
        {view && view.places.length > 0 && (
          <div className="apps-layout">
            <PlaceList view={view} selected={selected} onSelect={(app) => setNav({ ...nav, app })} />
            {selected && <Detail key={`${selected}|${from}|${days}`} id={selected} from={from} days={days} when={when} live={live} />}
          </div>
        )}
      </div>
    </>
  )
}

const LIST = new Intl.ListFormat('en-GB')

/** The sites and apps and their shares; the selection's highlight slides from row to row instead of jumping. */
function PlaceList({ view, selected, onSelect }: { view: PlacesView; selected: string | null; onSelect: (app: string) => void }) {
  const list = useRef<HTMLDivElement>(null)
  const shown = useRef<{ selected: string | null; view: PlacesView } | null>(null)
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
      {view.places.map((p) => (
        <PlaceRow key={p.id} place={p} share={p.ms / view.total_ms} selected={p.id === selected} onClick={() => onSelect(p.id)} />
      ))}
    </div>
  )
}

/** Time recorded each day of the week, each bar labeled; a day with time opens that day. */
function WeekBars({ view, today, onDay }: { view: PlacesView; today: string; onDay: (date: string) => void }) {
  const max = Math.max(1, ...view.per_day.map((d) => d.total_ms))
  return (
    <div className="bars" aria-label="Time recorded each day">
      {view.per_day.map((d, i) => (
        <button type="button" className={`bar${d.date === today ? ' today' : ''}`} key={d.date} disabled={d.total_ms === 0} title={d.total_ms > 0 ? `Open ${longDay(d.date)}` : undefined} onClick={() => onDay(d.date)}>
          {d.total_ms > 0 ? (
            <>
              <span>{duration(d.total_ms)}</span>
              <span className="fill" style={{ height: `${Math.max(4, (d.total_ms / max) * 60)}px`, animationDelay: `${i * 15}ms` }} />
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

/** The hours of the day it was used in, on a strip from morning to evening; half an hour or more is the darker fill. */
function HourStrip({ hours }: { hours: PlaceDetail['hours'] }) {
  const ms = new Map(hours.map((h) => [new Date(h.start_ms).getHours(), h.ms]))
  const lo = Math.min(8, ...ms.keys())
  const hi = Math.max(17, ...ms.keys())
  // A strip longer than a working day has no room for every label.
  const every = hi - lo < 14 ? 1 : 3
  return (
    <div className="app-strip" role="img" aria-label={`Used in the ${hoursList(hours.map((h) => h.start_ms))} ${hours.length === 1 ? 'hour' : 'hours'}`}>
      {Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((h) => (
        <span key={h} className="app-strip-cell" title={ms.has(h) ? duration(ms.get(h)!) : undefined}>
          <span className={`app-strip-mark${ms.has(h) ? (ms.get(h)! >= 30 * 60_000 ? ' most' : ' some') : ''}`} />
          <span>{h % every === 0 && (h % 12 || 12)}</span>
        </span>
      ))}
    </div>
  )
}

/** Its time on each day of the week, each bar labeled with its time and day. */
function DayStrip({ from, perDay }: { from: string; perDay: PlaceDetail['per_day'] }) {
  const ms = new Map(perDay.map((p) => [p.date, p.ms]))
  const max = Math.max(...ms.values())
  return (
    <div className="app-days">
      {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((date) => {
        const spent = ms.get(date)
        return (
          <span key={date} className="app-day">
            {spent !== undefined && (
              <>
                <span className="app-day-ms">{duration(spent)}</span>
                <span className="app-day-bar" style={{ height: `${Math.max(4, (spent / max) * 48)}px` }} />
              </>
            )}
            <span className="app-day-name">{shortDay(date).split(' ')[0]}</span>
          </span>
        )
      })}
    </div>
  )
}

function Detail({ id, from, days, when, live }: { id: string; from: string; days: number; when: string; live: boolean }) {
  const { data, error, refetch } = useQuery({ q: 'app', id, from, days }, { live })
  const [filter, setFilter] = useState('')
  const [remove, setRemove] = useState<RemoveTarget | null>(null)
  if (!data) return <div className="app-detail">{error && <EmptyState action={<Button onClick={refetch}>Try again</Button>}>Couldn’t load this.</EmptyState>}</div>
  const { place, sources, removes, also } = data
  // Pages nothing names have no address or app to go by: what their browsers' history holds is listed, each site a row.
  const other = !place.site && !place.app_id
  const range = { from: parseKey(from).getTime(), to: parseKey(addDays(from, days)).getTime(), when }
  const words = filter.trim().toLowerCase()
  const shown = sources.filter((s) => s.title.toLowerCase().includes(words) || s.url?.toLowerCase().includes(words))
  const seen = (s: Source) => {
    if (days > 1) return [...new Set([s.first_ms, s.last_ms].map((t) => shortDay(dateKey(new Date(t)))))].join(' and ')
    return s.kind === 'visit' ? clock(s.first_ms) : span(s.first_ms, s.last_ms)
  }
  const rows = words || !other ? shown.map((s) => [s]) : bySite(shown)
  // Two sites with one name are told apart by address.
  const siteOf = (s: Source) => (rows.filter(([r]) => r!.site && siteName(r!.site, r!.url) === siteName(s.site!, s.url)).length > 1 && !words ? s.site! : siteName(s.site!, s.url))
  const names = LIST.format([place.name, ...also])
  const rules = removes.map((w) => (w.kind === 'app' ? { match: 'app_id' as const, value: w.app_id, label: place.name } : { match: 'site' as const, value: w.site, label: w.site }))
  const target: RemoveTarget = {
    name: names,
    when,
    what: removes.map((w) => ({ ...w, from_wall_ms: range.from, to_wall_ms: range.to })),
    never: { text: `Never record ${LIST.format([...new Set(rules.map((r) => r.label))])} again`, rules },
  }
  return (
    <div className="app-detail">
      <div className="app-head">
        <PlaceIcon place={place} size={44} />
        <div className="grow">
          <h2 className="app-name">{place.name}</h2>
          <p className="app-time">{duration(place.ms)}</p>
        </div>
        {removes.length > 0 && <IconButton icon="trash" label={`Remove ${names} from ${when}`} onClick={() => setRemove(target)} />}
      </div>
      {days === 1 ? <HourStrip hours={data.hours} /> : <DayStrip from={from} perDay={data.per_day} />}
      {sources.length > 1 && (
        <label className="apps-filter">
          <Icon name="search" />
          <input placeholder="Search" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
      )}
      {shown.length > 0 ? (
        <div className="app-sources">
          {rows.map((pages) => {
            const s = pages[0]!
            const icon = s.site ? <SiteIcon site={s.site} size={24} /> : <AppIcon id={s.app.id} name={s.app.name} size={24} />
            if (pages.length === 1) return <SourceRow key={`${s.url ?? ''}|${s.title}`} s={s} date={from} icon={icon} title={s.label} where={other && s.site ? `${siteOf(s)} · ${seen(s)}` : seen(s)} range={range} />
            const site = { ...s, title: siteOf(s), url: new URL(s.url!).origin, ms: pages.reduce((n, p) => n + p.ms, 0), first_ms: Math.min(...pages.map((p) => p.first_ms)), last_ms: Math.max(...pages.map((p) => p.last_ms)) }
            return (
              <OpensTo key={siteKey(s)} row={{ s: site, date: from, icon, title: site.title, where: `${pages.length} pages · ${seen(site)}`, range }}>
                {pages.map((p) => (
                  <SourceRow key={`${p.url ?? ''}|${p.title}`} s={p} date={from} icon={null} title={p.label} where={seen(p)} range={range} />
                ))}
              </OpensTo>
            )
          })}
        </div>
      ) : (
        <p className="muted">{words ? `Nothing matches “${filter.trim()}”.` : other || place.site ? 'No pages recorded.' : 'No window titles recorded.'}</p>
      )}
      {remove && <RemoveDialog target={remove} onClose={() => setRemove(null)} />}
    </div>
  )
}

/** A site's pages together, as a session lists them, longest first; a page with no site stands alone. */
function bySite<T extends Source>(sources: readonly T[]): T[][] {
  const groups = [...Map.groupBy(sources, (s) => (s.url ? (siteKey(s) ?? s) : s)).values()]
  return groups.sort((a, b) => b.reduce((n, p) => n + p.ms, 0) - a.reduce((n, p) => n + p.ms, 0))
}
