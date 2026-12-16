import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { FoundHour, FoundItem, SearchResults } from '../../../../shared/search.ts'
import type { Source } from '../../../../shared/types.ts'
import { query, useQuery } from '../../lib/api.ts'
import { clock, hourLabel, seenAt } from '../../lib/format.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { AppIcon, openThing, SearchResult } from '../../ui/records.tsx'
import './search.css'

// Each kind (pages, files, windows, hours) shows this many, as Spotlight and Raycast do; docs/experience.md records them.
const FIRST = 5
const MORE = 25
interface Limit {
  things: number
  hours: number
}

const KIND = { page: 'Page', file: 'File', window: 'Window' } as const

type Row = { key: string; item: FoundItem } | { key: string; hour: FoundHour } | { key: string; recent: Source }

// Each group shows up to its own limit, so Show more on one leaves the other as it was.
function rows(r: SearchResults, limit: Limit): { things: Row[]; hours: Row[] } {
  const things = [...r.pages.slice(0, limit.things), ...r.files.slice(0, limit.things), ...r.windows.slice(0, limit.things)].map((item) => ({ key: `${item.kind}|${item.app_id}|${item.url ?? ''}|${item.file ?? ''}|${item.title}`, item }))
  const hours = r.hours.slice(0, limit.hours).map((hour) => ({ key: `hour|${hour.hour_id}`, hour }))
  return { things, hours }
}

/** Search across every day: what was seen, grouped as people remember it, each result opening the thing itself. Before
 * anything is typed it offers where you left off, as Raycast and Linear offer recents. */
export function SearchOverlay({ onClose, onOpenHour }: { onClose: () => void; onOpenHour: (startMs: number) => void }) {
  const [text, setText] = useState('')
  const [limit, setLimit] = useState<Limit>({ things: FIRST, hours: FIRST })
  // The selection is a row, not a position: rows added above it by Show more leave it on the same result.
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [shown, setShown] = useState<SearchResults | null>(null)
  const [highlight, setHighlight] = useState<{ top: number; height: number } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const toast = useToast()
  const typed = text.trim()
  const { data, error, current } = useQuery(typed ? { q: 'search', text: typed, per_group: Math.max(limit.things, limit.hours) } : null, { live: true })
  const { data: leftOff } = useQuery(typed ? null : { q: 'left_off' })
  // Only results for what is typed now can be opened. While the next ones load, the last stay in place, dimmed, so the
  // panel never blanks and jumps on a keystroke.
  const results = typed && data && current ? data : null
  const display = results ?? (typed ? shown : null)
  const stale = display !== null && results === null
  const { things, hours } = display ? rows(display, limit) : { things: [], hours: [] }
  const recents: Row[] = typed ? [] : (leftOff ?? []).map((s) => ({ key: `recent|${s.app.id}|${s.url ?? ''}|${s.title}`, recent: s }))
  const all = typed ? [...things, ...hours] : recents
  const active = Math.max(0, all.findIndex((r) => r.key === activeKey))
  // The clicked button goes away, so focus goes back to the field, where the keys work.
  const more = (group: keyof Limit) => {
    input.current?.focus()
    setLimit((l) => ({ ...l, [group]: MORE }))
  }

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    input.current?.focus()
    void query({ q: 'search_warm' }).catch(() => {})
    return () => before?.focus()
  }, [])
  useEffect(() => {
    setActiveKey(null)
    setLimit({ things: FIRST, hours: FIRST })
  }, [typed])
  useEffect(() => {
    if (results || !typed) setShown(results)
  }, [results, typed])
  // One highlight slides between rows instead of each row lighting up on its own.
  useLayoutEffect(() => {
    const el = list.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    setHighlight(el ? { top: el.offsetTop, height: el.offsetHeight } : null)
    el?.scrollIntoView({ block: 'nearest' })
  }, [active, display, leftOff, limit])

  const close = () => {
    setClosing(true)
    setTimeout(onClose, 140)
  }

  const open = async (row: Row) => {
    if (stale) return
    if ('hour' in row) {
      close()
      return onOpenHour(row.hour.start_wall_ms)
    }
    if ('recent' in row) {
      const s = row.recent
      const said = await openThing({ url: s.url, app_id: s.app.id, app_name: s.app.name, title: s.title })
      if (said) toast(said)
      return said?.error ? undefined : close()
    }
    const o = row.item.open
    if (o.kind === 'hour') return (onOpenHour(o.hour_start_wall_ms), close())
    const said = await openThing(o.kind === 'url' ? { url: o.url, app_id: row.item.app_id, app_name: row.item.app_name ?? '', title: null } : { url: null, app_id: o.app_id, app_name: o.app_name ?? row.item.app_name ?? 'the app', title: row.item.title })
    if (said) toast(said)
    if (!said?.error) close()
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' && all.length) {
      e.preventDefault()
      setActiveKey(all[Math.min(active + 1, all.length - 1)]!.key)
    } else if (e.key === 'ArrowUp' && all.length) {
      e.preventDefault()
      setActiveKey(all[Math.max(active - 1, 0)]!.key)
    } else if (e.key === 'Enter' && all[active]) {
      e.preventDefault()
      void open(all[active]!)
    }
  }

  // Escape closes; Tab cycles through the panel's own controls, so focus never slips behind it (a modal's contract).
  const onPanelKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      // Dialogs and popovers listen on window: unstopped, this Escape would also close (or answer "no" to) what is under Search.
      e.stopPropagation()
      return close()
    }
    if (e.key !== 'Tab') return
    const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('input, button')]
    const at = stops.indexOf(document.activeElement as HTMLElement)
    e.preventDefault()
    stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus()
  }

  const moreThings = limit.things === FIRST && display !== null && (display.more.some((g) => g !== 'hours') || [display.pages, display.files, display.windows].some((g) => g.length > FIRST))
  const moreHours = limit.hours === FIRST && display !== null && (display.more.includes('hours') || display.hours.length > FIRST)
  const tile = (icon: ReactNode) => <span className="search-tile">{icon}</span>
  const row = (r: Row, i: number) => {
    const [icon, name, sub] =
      'hour' in r
        ? [tile(<Icon name="today" />), `${hourLabel(r.hour.start_wall_ms)} · ${r.hour.title ?? r.hour.summary ?? 'Hour'}`, `Hour · ${seenAt(r.hour.start_wall_ms).split(',')[0]}`]
        : 'recent' in r
          ? [tile(<AppIcon id={r.recent.app.id} name={r.recent.app.name} size={20} />), r.recent.title, `${r.recent.site ?? r.recent.app.name} · ${clock(r.recent.last_ms)}`]
          : [tile(<AppIcon id={r.item.app_id} name={r.item.app_name ?? undefined} size={20} />), r.item.title, `${KIND[r.item.kind]} in ${r.item.app_name ?? r.item.app_id} · ${seenAt(Math.max(r.item.last_wall_ms, ...r.item.seen_in.map((h) => h.hour_start_wall_ms)))}`]
    return <SearchResult key={r.key} icon={icon} title={name} meta={sub} selected={i === active} onHover={() => setActiveKey(r.key)} onClick={() => void open(r)} />
  }

  return (
    <div className={`scrim search-scrim${closing ? ' closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="search-panel" role="dialog" aria-modal="true" aria-label="Search" onKeyDown={onPanelKey}>
        <div className="search-field">
          <Icon name="search" size={20} />
          <input ref={input} placeholder="Search everything you saw" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} aria-label="Search everything you saw" />
        </div>
        <div className={`search-results${stale ? ' stale' : ''}`} ref={list}>
          {highlight && <span className="search-highlight" style={{ transform: `translateY(${highlight.top}px)`, height: highlight.height }} />}
          {!typed && recents.length > 0 && (
            <div className="search-group">
              <h2 className="section-label">Where you left off</h2>
              {recents.map((r, i) => row(r, i))}
            </div>
          )}
          {!typed && leftOff && recents.length === 0 && <p className="search-note">Find any page, file, window or hour from every day Daylens has recorded.</p>}
          {typed && error && <p className="search-note">Search isn’t available right now. Try again in a moment.</p>}
          {results && all.length === 0 && (
            <div className="search-none">
              <p>Nothing you saw matches “{typed}”.</p>
              <p className="search-note">Try fewer words, or the name of a site or app.</p>
            </div>
          )}
          {display?.looser && all.length > 0 && <p className="search-note">Nothing had every word, so these have some of them.</p>}
          {things.length > 0 && (
            <div className="search-group">
              <h2 className="section-label">Pages, files and windows</h2>
              {things.map((r, i) => row(r, i))}
              {moreThings && (
                <Button kind="quiet" className="search-more" onClick={() => more('things')}>
                  Show more
                </Button>
              )}
            </div>
          )}
          {hours.length > 0 && (
            <div className="search-group">
              <h2 className="section-label">Hours</h2>
              {hours.map((r, i) => row(r, things.length + i))}
              {moreHours && (
                <Button kind="quiet" className="search-more" onClick={() => more('hours')}>
                  Show more
                </Button>
              )}
            </div>
          )}
        </div>
        <div className="search-foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>↵</kbd> to open
          </span>
          <span>
            <kbd>esc</kbd> to close
          </span>
        </div>
      </div>
    </div>
  )
}
