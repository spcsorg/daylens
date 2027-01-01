// An open session: it grows out of its row or block over a dimmed page, and goes back into it when closed.
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CalendarContext } from './SessionGesture.tsx'
import { createPortal } from 'react-dom'
import { OTHER_PAGES } from '../../../../shared/sites.ts'
import type { FirmShare } from '../../../../shared/firm.ts'
import type { TodayAction } from '../../../../shared/today.ts'
import type { Interval, Place, ProjectName, SessionItem, SessionView, WorkDetail } from '../../../../shared/sessions.ts'
import { act, useQuery, useShell } from '../../lib/api.ts'
import { clock, dateKey, duration, longDay, span } from '../../lib/format.ts'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { Popover, useDimmed, useToast } from '../../ui/overlays.tsx'
import { AppIcon, OpensTo, OtherIcon, SiteIcon, SourceRow } from '../../ui/records.tsx'
import { errorText } from '../../ui/status.tsx'
import { HourEditor, useHourEdit } from './HourEditor.tsx'
import { sessionAt } from './sessionAt.ts'
import './sessions.css'

const ENTERPRISE = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'
const OPEN_MS = 320
const CLOSE_MS = 220
const STILL_MS = 120
const CURVE = 'cubic-bezier(0.3, 0.1, 0.1, 1)'

export function PlaceIcon({ place, size }: { place: Place | undefined; size: number }) {
  if (!place) return <OtherIcon size={size} />
  return place.site ? <SiteIcon site={place.site} size={size} /> : <AppIcon id={place.app.id} name={place.app.name} size={size} />
}

/** "8:30 AM – 11:15 AM · 2h 45m"; pages only the browser's history knows have no length. */
export function when(s: SessionView): string {
  const time = s.end_ms - s.start_ms < 60_000 ? clock(s.start_ms) : `${clock(s.start_ms)} – ${clock(s.end_ms)}`
  return s.ms === null ? time : s.recorded ? `${time} · ${duration(s.ms)} recorded` : `${time} · ${duration(s.ms)}`
}

type ShareOf = (x: SessionItem) => { tag?: ReactNode; action?: ReactNode }

/** Whose work the firm gets each thing in a session as, and a way to keep only that private. What stays anyway has neither. */
function useShares(s: Interval, items: SessionItem[]): ShareOf {
  const all = items.flatMap((x) => [x, ...x.pages])
  const { data, current } = useQuery(ENTERPRISE && all.length ? { q: 'firm_items', ...s, items: all.map((x) => x.keys) } : null, { live: true })
  const toast = useToast()
  const shares = new Map((current ? data : null)?.map((share, i) => [all[i], share]))
  return (x) => {
    const share = shares.get(x)
    if (!share || share.state === 'here') return {}
    const kept = share.state === 'private'
    const keep = async () => {
      const r = await act({ a: 'firm_keep_item', ...s, keys: x.keys, on: !kept }).catch(() => null)
      if (!r?.ok) toast({ text: 'Couldn’t change it. Try again.', error: true })
    }
    return {
      tag: <span className="session-client"><Icon name={kept ? 'lock' : 'clients'} size={14} /><span>{kept ? 'Private' : share.clients.join(' and ')}</span></span>,
      action: <Button kind="quiet" aria-label={kept ? `Undo keeping ${x.label} private` : `Keep ${x.label} private`} onClick={() => void keep()}>{kept ? 'Undo' : 'Keep private'}</Button>,
    }
  }
}

/** A window or page; a site with several pages opens to them. */
function Item({ x, date, share }: { x: SessionItem; date: string; share: ShareOf }) {
  const { tag, action } = share(x)
  if (x.label === OTHER_PAGES)
    return (
      <div className="source-row plain">
        <div className="source-main">
          <OtherIcon />
          <span className="source-text">{OTHER_PAGES}</span>
          {!action && <span className="source-ms">{duration(x.ms)}</span>}
        </div>
        {action && <><div className="source-action">{action}</div><div className="source-end">{tag}<span className="source-ms">{duration(x.ms)}</span></div></>}
      </div>
    )
  const row = { s: x, date, icon: <PlaceIcon place={x} size={20} />, title: x.label, where: x.where, line: true, tag, action }
  if (x.pages.length === 0) return <SourceRow {...row} />
  return (
    <OpensTo row={row}>
      {x.pages.map((p) => (
        <SourceRow key={`${p.url ?? ''}|${p.title}`} s={p} date={date} icon={null} title={p.label} where={null} line {...share(p)} />
      ))}
    </OpensTo>
  )
}

/** What a group was for, and for a project the menu that merges it with another. */
function WorkHeading({ g }: { g: WorkDetail }) {
  const [menu, setMenu] = useState(false)
  const toast = useToast()
  const change = async (a: TodayAction, done: string, undo?: () => void) => {
    setMenu(false)
    const r = await act(a)
    if (!r.ok) return toast({ text: errorText(r.error), error: true })
    toast({ text: done, action: undo && { label: 'Undo', run: undo } })
  }
  const apart = (p: ProjectName) => `${p.name} is its own project`
  const merge = (from: ProjectName, into: ProjectName, undo?: () => void): Promise<void> =>
    change({ a: 'merge_project', from: from.folders, into: into.folders }, `${from.name} is now part of ${into.name}`, undo)
  const separate = (p: ProjectName, undo?: () => void): Promise<void> => change({ a: 'merge_project', from: p.folders, into: null }, apart(p), undo)
  const split = (p: ProjectName): Promise<void> =>
    change({ a: 'split_project', folder: p.folders[0]!, apart: true }, apart(p), () => void change({ a: 'split_project', folder: p.folders[0]!, apart: false }, `${p.name} is part of ${g.name}`))
  const { folders, others, merged, joined } = g.project ?? { folders: [], others: [], merged: [], joined: [] }
  const mine = { name: g.name, folders }
  return (
    <div className={`work-heading${menu ? ' menu-open' : ''}`}>
      <h3>
        <span className="project-dot" />
        {g.name}
      </h3>
      {others.length + merged.length + joined.length > 0 && (
        <div className="source-more">
          <IconButton icon="more" label={`More for ${g.name}`} onClick={() => setMenu((m) => !m)} />
          <Popover open={menu} onClose={() => setMenu(false)}>
            {others.map((p) => (
              <button key={p.name} type="button" className="menu-item" onClick={() => void merge(mine, p, () => void separate(mine))}>
                Merge into {p.name}
              </button>
            ))}
            {merged.length + joined.length > 0 && others.length > 0 && <div className="menu-sep" />}
            {merged.map((p) => (
              <button key={p.name} type="button" className="menu-item" onClick={() => void separate(p, () => void merge(p, mine))}>
                Separate {p.name}
              </button>
            ))}
            {joined.map((p) => (
              <button key={p.name} type="button" className="menu-item" onClick={() => void split(p)}>
                Separate {p.name}
              </button>
            ))}
          </Popover>
        </div>
      )}
      <span className="grow" />
      {g.ms > 0 && duration(g.ms)}
    </div>
  )
}

function shareText({ state, clients, waits, partial_ms }: FirmShare, firm: string): string {
  if (state === 'here') return `Not sent to ${firm}`
  if (state === 'private') return `Kept private from ${firm}`
  const time = partial_ms ? duration(partial_ms) : 'this'
  if (!clients.length) return `${firm} has ${time}`
  return `${firm} gets ${time} ${waits ? 'tomorrow ' : ''}as ${clients.join(' and ')}`
}

/** What the firm gets of a session, and a way to keep it private. */
function Shared({ start, end }: { start: number; end: number }) {
  const firm = useShell()?.workAccount?.member?.orgName
  const { data } = useQuery({ q: 'firm_share', start_ms: start, end_ms: end }, { live: true })
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  if (!firm || !data) return null
  const keep = async (on: boolean) => {
    setBusy(true)
    const r = await act({ a: 'firm_keep', start_ms: start, end_ms: end, on }).catch(() => null)
    setBusy(false)
    if (!r?.ok) toast({ text: 'Couldn’t change it. Try again.', error: true })
  }
  return (
    <div className="session-shared">
      <Icon name={data.state === 'firm' ? 'clients' : 'lock'} />
      <span className="grow">{shareText(data, firm)}</span>
      {data.state === 'firm' && <Button loading={busy} onClick={() => void keep(true)}>Keep private</Button>}
      {data.state === 'private' && <Button kind="quiet" loading={busy} onClick={() => void keep(false)}>Undo</Button>}
    </div>
  )
}

interface Props {
  // The row or block it grows from; without one it fades in.
  from?: () => HTMLElement | null
  onClose: () => void
  onAsk?: (question: string) => void
  onMark?: (name: string) => void
}

/** The session at a moment, for a screen that hasn't read its day. */
export function SessionCardAt({ at, ...props }: Props & { at: number }) {
  const { data } = useQuery({ q: 'sessions', date: dateKey(new Date(at)) }, { live: true })
  const s = data && sessionAt(data.sessions, at)
  return s && <SessionCard {...props} s={s} />
}

export function SessionCard({ s, from, onClose, onAsk, onMark }: Props & { s: SessionView }) {
  const recorded = s.recorded ?? s
  const calendar = useContext(CalendarContext)
  const { data, error, current } = useQuery({ q: 'session', start_ms: recorded.start_ms, end_ms: recorded.end_ms, apps: s.places.map(p => p.app.id) }, { live: Date.now() - recorded.end_ms < 24 * 3_600_000 })
  useDimmed()
  const scrim = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const [closing, setClosing] = useState(false)
  const editor = useHourEdit(s.hour_ms ?? 0, 'session', () => card.current)
  const editing = editor.edit !== null
  const ready = data !== null || error !== null

  const grow = useCallback((opening: boolean) => {
    const el = card.current!
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const source = from?.()?.getBoundingClientRect()
    const timing = { duration: still ? STILL_MS : opening ? OPEN_MS : CLOSE_MS, easing: CURVE, fill: 'both' as const }
    const play = (target: Element, frames: Keyframe[], extra: KeyframeAnimationOptions = {}) => target.animate(opening ? frames : [...frames].reverse(), { ...timing, ...extra })
    const fades = [play(scrim.current!, [{ opacity: 0 }, { opacity: 1 }])]
    if (still || !source) return [...fades, play(el, [{ opacity: 0 }, { opacity: 1 }])]
    const to = el.getBoundingClientRect()
    const place = (r: DOMRect) => ({ position: 'fixed', maxHeight: 'none', left: '0px', top: '0px', width: `${r.width}px`, height: `${r.height}px`, transform: `translate(${r.left}px, ${r.top}px)` })
    el.style.setProperty('--card-w', `${to.width}px`)
    const body = el.querySelector('.session-body')!
    return [
      ...fades,
      play(el, [{ ...place(source), boxShadow: '0 0 0 0 transparent' }, place(to)]),
      play(body, [{ opacity: 0 }, { opacity: 0, offset: 0.25 }, { opacity: 1 }]),
    ]
  }, [from])

  useLayoutEffect(() => {
    if (!ready) return
    onMark?.('hour_painted')
    const source = from?.()
    const before = document.activeElement as HTMLElement | null
    const el = card.current!
    const moves = grow(true)
    // The row is the card while it is open, so only one of them shows.
    if (source) source.style.visibility = 'hidden'
    el.focus()
    void Promise.all(moves.map((m) => m.finished)).then(() => moves.forEach((m) => m.cancel()), () => {})
    return () => {
      moves.forEach((m) => m.cancel())
      if (source) source.style.visibility = ''
      if (el.contains(document.activeElement) || document.activeElement === document.body) (source ?? before)?.focus({ preventScroll: true })
    }
    // Once per opening: later reads change what's in the card, not where it came from.
  }, [ready])

  const close = useCallback(() => {
    if (closing || !card.current) return onClose()
    setClosing(true)
    // A quick calendar change can unmount this card before its exit finishes.
    const finish = () => { if (card.current) onClose() }
    void Promise.all(grow(false).map((m) => m.finished)).then(finish, finish)
  }, [closing, grow, onClose])

  useEffect(() => {
    // A dialog or menu opened over the card gets the keys until it closes.
    const onKey = (e: KeyboardEvent) => {
      const el = card.current
      if (!el || [...document.querySelectorAll('[aria-modal="true"]')].at(-1) !== el) return
      if (e.key === 'Escape') return editing ? editor.close() : close()
      if (e.key !== 'Tab') return
      const stops = [...el.querySelectorAll<HTMLElement>('button:enabled, input:enabled, textarea:enabled')]
      const [first, last] = [stops[0], stops.at(-1)]
      const at = document.activeElement
      if (el.contains(at) && at !== el && at !== (e.shiftKey ? first : last)) return
      e.preventDefault()
      ;(e.shiftKey ? last : first)?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing, close])

  const groups = (data?.groups ?? []).filter((g) => g.items.length > 0)
  const share = useShares({ start_ms: recorded.start_ms, end_ms: recorded.end_ms }, groups.flatMap((g) => g.items))
  if (!ready) return null
  const date = dateKey(new Date(recorded.start_ms))
  const ask = () => {
    onClose()
    onAsk!(`What was I doing ${span(recorded.start_ms, recorded.end_ms)} ${date === dateKey(new Date()) ? 'today' : `on ${longDay(date)}`}?`)
  }
  return createPortal(
    <div className="session-layer" data-closing={closing || undefined}>
      <div className="session-scrim" ref={scrim} onMouseDown={close} />
      <div className="session-card" ref={card} role="dialog" aria-modal="true" aria-label={s.title} tabIndex={-1} data-project={s.work[0]?.color ?? 0}>
        <div className="session-head">
          <PlaceIcon place={s.places[0]} size={40} />
          <div className="grow">
            <h2>{s.title}</h2>
            <p>{when(s)}</p>
            {s.recorded && <p>Recorded {longDay(date)}, {span(recorded.start_ms, recorded.end_ms)}</p>}
          </div>
          <IconButton icon="x" label="Close" onClick={close} />
        </div>
        <div className="session-body">
          <div className="session-inside">
            {ENTERPRISE && <Shared start={recorded.start_ms} end={recorded.end_ms} />}
            {error && <p className="muted">Couldn’t read what’s in this session.</p>}
            {editor.edit ? <HourEditor e={editor} /> : s.summary && <p>{s.summary}</p>}
            {current && data?.previous?.map(edit => <p key={edit.id} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><strong>{edit.title}</strong>{edit.body && '\n' + edit.body}</p>)}
            {s.ms !== null && groups.length > 1 && (
              <div className="session-split" aria-hidden="true">
                {groups.map((g) => (
                  <span key={g.key} data-project={g.color} style={{ flexGrow: g.ms }} />
                ))}
              </div>
            )}
            {groups.map((g) => (
              <section key={g.key} data-project={g.color}>
                <WorkHeading g={g} />
                {g.items.map((x) => (
                  <Item key={`${x.app.id}|${x.url ?? ''}|${x.title}`} x={x} date={date} share={share} />
                ))}
              </section>
            ))}
          </div>
          <div className="session-foot">
            {s.recorded && calendar && <Button kind="quiet" onClick={() => { onClose(); calendar.save(s, recorded) }}>Restore recorded time</Button>}
            {s.hour_ms !== null && (
              <Button disabled={editing} onClick={() => editor.open(s.title, s.summary ?? '')}>
                Edit
              </Button>
            )}
            {s.edited && data?.edit_id != null && (
              <Button kind="quiet" loading={editor.busy} onClick={() => void editor.undo(data.edit_id!)}>
                Undo edit
              </Button>
            )}
            <span className="grow" />
            {onAsk && (
              <Button onClick={ask}>
                <Icon name="ask" />
                Ask about this
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
