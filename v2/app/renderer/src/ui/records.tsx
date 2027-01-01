// The rows that show the record: a week block, an app, a search result, a window or page.
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { siteName } from '../../../shared/sites.ts'
import type { Place } from '../../../shared/apps.ts'
import type { DeleteWhat, Source } from '../../../shared/types.ts'
import { act } from '../lib/api.ts'
import { Icon } from './Icon.tsx'
import { monogram } from './monogram.ts'
import { iconSrc } from './ownColor.ts'
import { addDays, clock, dayMonth, duration, hourLabel, parseKey, span } from '../lib/format.ts'
import { Button, Checkbox, IconButton } from './controls.tsx'
import { Dialog, Popover, useToast } from './overlays.tsx'
import { errorText } from './status.tsx'

function Tile({ src, name, size }: { src: string | null; name: string | null; size: number }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (!src || failed === src)
    return (
      <span className="app-icon blank" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.56) }}>
        {monogram(name)}
      </span>
    )
  return <img className="app-icon" width={size} height={size} src={src} alt="" onError={() => setFailed(src)} />
}

export function AppIcon({ id, name, size = 20 }: { id: string | null; name?: string; size?: number }) {
  return <Tile src={iconSrc({ app_id: id, site: null })} name={name ?? id} size={size} />
}

export function SiteIcon({ site, size = 20 }: { site: string; size?: number }) {
  return <Tile src={iconSrc({ app_id: null, site })} name={site} size={size} />
}

/** Pages nothing names. */
export function OtherIcon({ size = 20 }: { size?: number }) {
  return (
    <span className="app-icon blank" aria-hidden="true" style={{ width: size, height: size }}>
      <Icon name="globe" />
    </span>
  )
}

/** A site's or app's icon. An app's own stands for its site's too. */
export function PlaceIcon({ place, size }: { place: Pick<Place, 'name' | 'app_id' | 'site'>; size?: number }) {
  if (place.app_id) return <AppIcon id={place.app_id} name={place.name} size={size} />
  return place.site ? <SiteIcon site={place.site} size={size} /> : <OtherIcon size={size} />
}

// The app row is 60px tall, with 2px between rows. Keep a few more on each side for scrolling and Tab.
const STEP = 62
type ListRows = { count: number; children: (first: number, end: number) => ReactNode } | { count?: never; children: ReactNode }

/** Rows to pick from, whose highlight slides from row to row instead of jumping. `of` is what they list. */
export function SlidingList({ of, selected, count, children }: { of: unknown; selected: string | null } & ListRows) {
  const list = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ first: 0, end: 16 })
  useLayoutEffect(() => {
    if (count === undefined) return
    const el = list.current!
    const measure = () => {
      const first = Math.max(0, Math.floor(el.scrollTop / STEP) - 4)
      const end = Math.ceil((el.scrollTop + el.clientHeight) / STEP) + 4
      setRange(r => r.first === first && r.end === end ? r : { first, end })
    }
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    el.addEventListener('scroll', measure)
    measure()
    return () => {
      watch.disconnect()
      el.removeEventListener('scroll', measure)
    }
  }, [count])
  const first = Math.min(range.first, Math.max(0, (count ?? 0) - 1))
  const end = Math.min(range.end, count ?? 0)
  const shown = useRef<{ selected: string | null; of: unknown } | null>(null)
  const [mark, setMark] = useState<{ y: number; h: number; slides: boolean } | null>(null)
  useLayoutEffect(() => {
    // Only a new pick on the same list slides; a refresh or another day places the mark directly.
    const slides = shown.current !== null && shown.current.of === of && shown.current.selected !== selected
    shown.current = { selected, of }
    const on = list.current?.querySelector<HTMLElement>('[aria-current="true"]')
    setMark(on ? { y: on.offsetTop, h: on.offsetHeight, slides } : null)
  }, [selected, of, first, end])
  return (
    <div className="apps-list" ref={list} style={count === undefined ? undefined : { overflowAnchor: 'none' }}>
      {mark && <span className={`apps-list-mark${mark.slides ? ' slides' : ''}`} style={{ transform: `translateY(${mark.y}px)`, height: mark.h }} />}
      {first > 0 && <div aria-hidden="true" style={{ flex: 'none', height: first * STEP - 2 }} />}
      {typeof children === 'function' ? children(first, end) : children}
      {count !== undefined && end < count && <div aria-hidden="true" style={{ flex: 'none', height: (count - end) * STEP - 2 }} />}
    </div>
  )
}

/** A site or an app and its time, over a bar of its `share` (0 to 1) of the whole. */
export function PlaceRow({ place, share, selected, onClick }: { place: Place; share: number; selected: boolean; onClick: () => void }) {
  return (
    <button type="button" className="app-row" aria-current={selected} onClick={onClick}>
      <PlaceIcon place={place} size={28} />
      <span className="app-row-name">{place.name}</span>
      <span className="app-row-ms">{duration(place.ms)}</span>
      <span className="app-row-share">
        <span style={{ width: `${share * 100}%` }} />
      </span>
    </button>
  )
}

export function SearchResult({ icon, title, meta, end, selected, onHover, onClick }: { icon: ReactNode; title: string; meta?: string; end?: ReactNode; selected: boolean; onHover: () => void; onClick: () => void }) {
  return (
    <button type="button" className="search-result" aria-selected={selected} onMouseMove={onHover} onClick={onClick}>
      {icon}
      <span className="search-result-text">
        <span className="search-result-title">{title}</span>
        {meta && <span className="search-result-meta">{meta}</span>}
      </span>
      {end && <span className="search-result-end">{end}</span>}
    </button>
  )
}

export interface RemoveTarget {
  // What the question names: "Cursor", "docs.google.com".
  name: string
  // "5 March", "4–10 March".
  when: string
  what: DeleteWhat[]
  // One rule for each of `what`.
  never: { text: string; rules: { match: 'app_id' | 'site'; value: string; label: string }[] }
}

/** Removing an app or a site from a day or a week, optionally never recording it again. */
export function RemoveDialog({ target, onClose }: { target: RemoveTarget; onClose: () => void }) {
  const [never, setNever] = useState(false)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const remove = async () => {
    setBusy(true)
    for (const [i, what] of target.what.entries()) {
      const r = await act({ a: 'delete', what, ...(never ? { never: target.never.rules[i] } : {}) })
      if (r.ok) continue
      setBusy(false)
      return toast({ text: errorText(r.error), error: true })
    }
    setBusy(false)
    onClose()
    toast({ text: `Removed ${target.name} from ${target.when}.` })
  }
  return (
    <Dialog onClose={onClose} label="Remove">
      <p>
        Remove {target.name} from {target.when}? Everything Daylens recorded from {target.name} {target.when.includes('–') ? 'on those days' : 'that day'} is deleted from this computer.
      </p>
      <Checkbox checked={never} onChange={setNever}>
        {target.never.text}
      </Checkbox>
      <div className="dialog-actions">
        <Button kind="danger" onClick={() => void remove()} disabled={busy}>
          Remove
        </Button>
        <Button onClick={onClose} autoFocus>
          Cancel
        </Button>
      </div>
    </Dialog>
  )
}

/** Opens a page, or the file a window showed when Daylens knows it and it still exists; otherwise the app, saying why. */
export async function openThing(t: { url: string | null; app_id: string; app_name: string; title: string | null }): Promise<{ text: string; error?: boolean } | null> {
  const r = t.url ? await act({ a: 'open_url', url: t.url }) : await act({ a: 'open_app', id: t.app_id, title: t.title })
  if (!r.ok) return { text: errorText(r.error), error: true }
  const fell = (r.result as { fell_back?: 'no_document' | 'document_gone' } | undefined)?.fell_back
  if (fell === 'document_gone') return { text: `That file isn’t where it was anymore, so Daylens opened ${t.app_name}.` }
  if (fell === 'no_document') return { text: `${t.app_name} doesn’t tell Daylens which file this was, so Daylens opened the app.` }
  return null
}

/** A row that opens in place to the rows under it, as a site opens to its pages. */
export function OpensTo({ row, children }: { row: ComponentProps<typeof SourceRow>; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <SourceRow {...row} expands={{ open, toggle: () => setOpen(!open) }} />
      <div className="source-pages" data-open={open || undefined} inert={!open}>
        <div>{children}</div>
      </div>
    </>
  )
}

/** A window or page: opens the thing itself; its menu keeps it out or removes it from the day.
 *  `line` puts where it was beside the title instead of under it, as in an open session. With `expands` it opens in place.
 *  `tag` stands before its time, and `action` beside that while the row is pointed at. */
export function SourceRow({ s, date, icon, title = s.title, where, line, range, expands, tag, action }: { tag?: ReactNode; action?: ReactNode; s: Source; date: string; icon?: ReactNode; title?: string; where?: string | null; line?: boolean; range?: { from: number; to: number; when: string }; expands?: { open: boolean; toggle: () => void } }) {
  const [menu, setMenu] = useState(false)
  const [remove, setRemove] = useState<RemoveTarget | null>(null)
  const toast = useToast()
  const open = async () => {
    const said = await openThing({ url: s.url, app_id: s.app.id, app_name: s.app.name, title: s.title })
    if (said) toast(said)
  }
  const isPage = s.kind !== 'window' && s.site !== null
  const rule = isPage ? { match: 'site' as const, value: s.site!, label: s.site! } : { match: 'app_id' as const, value: s.app.id, label: s.app.name }
  const from = range?.from ?? parseKey(date).getTime()
  const to = range?.to ?? parseKey(addDays(date, 1)).getTime()
  const when = range?.when ?? dayMonth(date)
  const dates = { from_wall_ms: from, to_wall_ms: to }
  const target: RemoveTarget = {
    name: rule.label,
    when,
    what: [isPage ? { kind: 'site', site: s.site!, ...dates } : { kind: 'app', app_id: s.app.id, ...dates }],
    never: { text: isPage ? 'Never record this site again' : `Never record ${s.app.name} again`, rules: [rule] },
  }
  const neverNow = async () => {
    setMenu(false)
    const r = await act({ a: 'exclude', rule })
    toast(r.ok ? { text: `Daylens won’t record ${rule.label} from now on.` } : { text: errorText(r.error), error: true })
  }
  const place = where !== undefined ? where : s.kind === 'visit' ? `Opened in ${s.app.name} · ${clock(s.first_ms)}` : `${isPage ? siteName(s.site!, s.url) : s.app.name} · ${span(s.first_ms, s.last_ms)}`
  const time = s.ms > 0 ? <span className="source-ms">{duration(s.ms)}</span> : line && s.kind === 'visit' && <span className="source-ms">{clock(s.first_ms)}</span>
  return (
    <div className={`source-row${menu ? ' menu-open' : ''}`}>
      <button type="button" className="source-main" aria-expanded={expands?.open} onClick={() => (expands ? expands.toggle() : void open())}>
        {icon !== undefined ? icon : <AppIcon id={s.app.id} name={s.app.name} size={18} />}
        <span className={line ? 'source-text line' : 'source-text'}>
          <span className="source-title">{title}</span>
          {place && <span className="source-where">{place}</span>}
        </span>
        {!action && time}
      </button>
      {action && (
        <>
          <div className="source-action">{action}</div>
          <div className="source-end" onClick={() => (expands ? expands.toggle() : void open())}>{tag}{time}</div>
        </>
      )}
      <div className="source-more">
        <IconButton icon="more" label="More" onClick={() => setMenu((m) => !m)} />
        <Popover open={menu} onClose={() => setMenu(false)}>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setMenu(false)
              void open()
            }}
          >
            Open in {s.app.name}
          </button>
          <button type="button" className="menu-item" onClick={() => void neverNow()}>
            {isPage ? 'Never record this site' : `Never record ${s.app.name}`}
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item danger"
            onClick={() => {
              setMenu(false)
              setRemove(target)
            }}
          >
            Remove from {when}
          </button>
        </Popover>
      </div>
      {remove && <RemoveDialog target={remove} onClose={() => setRemove(null)} />}
    </div>
  )
}
