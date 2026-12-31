import { CLAUDE_FIRST } from '../../../../shared/firm.ts'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { PageUnit } from '../../../../shared/page.ts'
import type { FoundHour, FoundItem, SearchResults, SearchTime } from '../../../../shared/search.ts'
import { siteName } from '../../../../shared/sites.ts'
import type { Source } from '../../../../shared/types.ts'
import { useQuery } from '../../lib/api.ts'
import { clock, duration, hourLabel, seenAt } from '../../lib/format.ts'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useDimmed, useToast } from '../../ui/overlays.tsx'
import { errorText } from '../../ui/status.tsx'
import { AppIcon, openThing, SearchResult, SiteIcon } from '../../ui/records.tsx'
import { askAside, get, leaveAside, loadHarnesses, open as openChat, stop, useChat, warm } from '../chat/store.ts'
import { Thread } from '../chat/Thread.tsx'
import { isQuestion } from './question.ts'
import { TimeFound, type Days } from './TimeFound.tsx'
import './search.css'

// Each kind (pages, files, windows, hours) shows this many, as Spotlight and Raycast do; docs/experience.md records them.
const FIRST = 5
const MORE = 25
interface Limit {
  things: number
  hours: number
}

const KIND = { file: 'File', window: 'Window' } as const

type Part = SearchTime['rows'][number]
type Row = { key: string } & ({ item: FoundItem } | { hour: FoundHour } | { recent: Source } | { time: SearchTime } | { part: Part } | { ask: string })

const siteOf = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, '') ?? url
const same = (a: { url: string | null; app_id: string | null; title: string }) => a.url ?? `${a.app_id}|${a.title}`

// Each group shows up to its own limit, so Show more on one leaves the other as it was.
function rows(r: SearchResults, t: SearchTime | null, limit: Limit): { found: Row[]; things: Row[]; hours: Row[] } {
  const found: Row[] = t ? [{ key: 'time', time: t }, ...t.rows.map((part) => ({ key: `part|${part.site}|${part.url}|${part.name}`, part }))] : []
  // Asked for time, that is the whole answer.
  if (t?.asked) return { found, things: [], hours: [] }
  const listed = new Set(t?.rows.map((p) => same({ ...p, title: p.name })))
  const seen = (all: FoundItem[]) => all.filter((i) => !listed.has(same(i))).slice(0, limit.things)
  const things = [...seen(r.pages), ...seen(r.files), ...seen(r.windows)].map((item) => ({ key: `${item.kind}|${item.app_id}|${item.url ?? ''}|${item.file ?? ''}|${item.title}`, item }))
  const hours = r.hours.slice(0, limit.hours).map((hour) => ({ key: `hour|${hour.hour_id}`, hour }))
  return { found, things, hours }
}

/** Search across every day: the time on an app or site named, and what was seen, grouped as people remember it, each
 * opening the thing itself. Before anything is typed it offers where you left off, as Raycast and Linear offer recents.
 * With `chat`, a question is answered here: `ask` takes it to Chat when no AI has been chosen yet. `other`: typing its
 * word and pressing Enter opens the other Daylens on this computer. */
export function SearchOverlay({ onClose, onOpenHour, onOpenDate, chat, other }: { other: { word: 'enterprise' | 'individual'; open?: () => void }; onClose: () => void; onOpenHour: (startMs: number) => void; onOpenDate: (unit: PageUnit, date: string) => void; chat?: { show: () => void; ask: (text: string) => void } }) {
  useDimmed()
  const [text, setText] = useState('')
  const [limit, setLimit] = useState<Limit>({ things: FIRST, hours: FIRST })
  // The selection is a row, not a position: rows added above it by Show more leave it on the same result.
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [shown, setShown] = useState<{ found: SearchResults; time: SearchTime | null } | null>(null)
  // How far back the time goes, once chosen.
  const [days, setDays] = useState<Days | undefined>()
  // The question that turned the results into a conversation.
  const [asked, setAsked] = useState<string | null>(null)
  const { aside, tab, agent } = useChat()
  const [highlight, setHighlight] = useState<{ top: number; height: number } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const toast = useToast()
  const typed = asked === null ? text.trim() : ''
  const { data, error, current } = useQuery(typed ? { q: 'search', text: typed, per_group: Math.max(limit.things, limit.hours) } : null, { live: true })
  const first = useQuery(typed ? { q: 'search_time', text: typed } : null)
  const again = useQuery(typed && days !== undefined ? { q: 'search_time', text: typed, days } : null)
  // The days before stay until the chosen ones are counted.
  const chosen = useRef<{ typed: string; time: SearchTime | null }>(null)
  if (days !== undefined && again.current) chosen.current = { typed, time: again.data }
  const time = (days !== undefined && chosen.current?.typed === typed && chosen.current.time) || first.data
  const { data: leftOff } = useQuery(typed || asked !== null ? null : { q: 'left_off' })
  // Only results for what is typed now can be opened. While the next ones load, the last stay in place, dimmed, so the
  // panel never blanks and jumps on a keystroke.
  const results = typed && data && current && (first.current || first.error) ? { found: data, time: first.current ? time : null } : null
  const display = results ?? (typed ? shown : null)
  const stale = display !== null && results === null
  const { found, things, hours } = display ? rows(display.found, display.time, limit) : { found: [], things: [], hours: [] }
  const recents: Row[] = typed || asked !== null ? [] : (leftOff ?? []).map((s) => ({ key: `recent|${s.app.id}|${s.url ?? ''}|${s.title}`, recent: s }))
  const word = typed.toLowerCase()
  const edition = word === other.word || (other.word === 'individual' && word === 'personal')
  const command = edition ? other.open : undefined
  const missing = edition && !command
  const ask: Row[] = chat && typed && display && !missing ? [{ key: 'ask', ask: typed }] : []
  // A question is asked first, unless the record answers it here.
  const askFirst = found.length === 0 && isQuestion(typed)
  const all = typed ? [...(askFirst ? ask : []), ...found, ...things, ...hours, ...(askFirst ? [] : ask)] : recents
  // What is left of the name being typed, kept while the next letter is looked up.
  const full = shown?.time?.full ?? ''
  const rest = typed && full.toLowerCase().startsWith(text.toLowerCase()) ? full.slice(text.length) : ''
  const active = Math.max(missing ? -1 : 0, all.findIndex((r) => r.key === activeKey))
  // The clicked button goes away, so focus goes back to the field, where the keys work.
  const more = (group: keyof Limit) => {
    input.current?.focus()
    setLimit((l) => ({ ...l, [group]: MORE }))
  }

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    // A list in the title bar closes as Search opens over it, so its icon takes the focus back.
    const icon = before?.closest('.chat-menu-at')?.querySelector<HTMLElement>('.icon-btn')
    input.current?.focus()
    return () => {
      leaveAside()
      ;(before?.isConnected ? before : icon)?.focus()
    }
  }, [])
  useEffect(() => {
    if (chat && askFirst) warm()
  }, [askFirst])
  // An agent's session named in an answer opens in Chat.
  const was = useRef({ tab, agent })
  useEffect(() => {
    if (was.current.tab === tab && was.current.agent === agent) return
    chat?.show()
    close()
  }, [tab, agent])
  useEffect(() => {
    setActiveKey(null)
    setDays(undefined)
    setLimit({ things: FIRST, hours: FIRST })
  }, [typed])
  useEffect(() => {
    if (results || !typed) setShown(results)
  }, [results?.found, results?.time, typed])
  // One highlight slides between rows instead of each row lighting up on its own.
  useLayoutEffect(() => {
    const el = list.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    setHighlight(el ? { top: el.offsetTop, height: el.offsetHeight } : null)
    el?.scrollIntoView({ block: 'nearest' })
  }, [active, display?.found, display?.time, leftOff, limit])

  const close = () => {
    setClosing(true)
    setTimeout(onClose, 140)
  }

  const openThis = async (thing: Parameters<typeof openThing>[0]) => {
    const said = await openThing(thing)
    if (said) toast(said)
    if (!said?.error) close()
  }

  const type = (next: string) => {
    setText(next)
    input.current?.focus()
  }

  const asking = useRef(false)
  const askHere = (question: string) => {
    if (asking.current) return
    const pick = get().pick
    if (!pick || (pick.harness === 'daylens' && pick.model === CLAUDE_FIRST && asked === null)) return (close(), chat!.ask(question))
    asking.current = true
    if (asked === null) {
      setAsked(question)
      void loadHarnesses().catch(() => {})
    }
    type('')
    askAside(question, asked === null ? null : (aside[0]?.chat_id ?? null)).catch((err: Error) => {
      toast({ text: errorText(err.message), error: true })
      if (asked === null) setAsked(null)
      type(question)
    }).finally(() => (asking.current = false))
  }
  // Enter can come before the results do. A question is then asked, unless they answer it.
  const entered = useRef('')
  useEffect(() => {
    if (results && askFirst && chat && entered.current === typed) askHere(typed)
    if (results || !typed) entered.current = ''
  }, [results?.found, results?.time, typed])
  useEffect(() => {
    if (again.error) toast({ text: errorText(again.error), error: true })
  }, [again.error])

  const back = () => {
    leaveAside()
    type(asked!)
    setAsked(null)
  }

  const open = async (row: Row) => {
    if (stale) return
    if ('ask' in row) return askHere(row.ask)
    if ('time' in row) return openThis({ url: row.time.site && `https://${row.time.site}`, app_id: row.time.app_id ?? '', app_name: row.time.name, title: null })
    if ('part' in row) {
      const p = row.part
      return p.app_name === null ? type(`time in ${p.name}`) : openThis({ url: p.url, app_id: p.app_id ?? '', app_name: p.app_name, title: p.name })
    }
    if ('hour' in row) {
      close()
      return onOpenHour(row.hour.start_wall_ms)
    }
    if ('recent' in row) {
      const s = row.recent
      return openThis({ url: s.url, app_id: s.app.id, app_name: s.app.name, title: s.title })
    }
    const o = row.item.open
    if (o.kind === 'hour') return (onOpenHour(o.hour_start_wall_ms), close())
    return openThis(o.kind === 'url' ? { url: o.url, app_id: row.item.app_id, app_name: row.item.app_name ?? '', title: null } : { url: null, app_id: o.app_id, app_name: o.app_name ?? row.item.app_name ?? 'the app', title: row.item.title })
  }

  const last = aside.at(-1)
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (command && e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) command()
      return
    }
    if (asked !== null) {
      if (e.key === 'Enter' && text.trim() && last && last.state !== 'answering') askHere(text.trim())
      return
    }
    if (rest && !e.shiftKey && (e.key === 'Tab' || (e.key === 'ArrowRight' && e.currentTarget.selectionStart === text.length))) {
      e.preventDefault()
      e.stopPropagation()
      return setText(full)
    }
    if (e.key === 'ArrowDown' && all.length) {
      e.preventDefault()
      setActiveKey(all[Math.min(active + 1, all.length - 1)]!.key)
    } else if (e.key === 'ArrowUp' && all.length) {
      e.preventDefault()
      setActiveKey(all[Math.max(active - 1, 0)]!.key)
    } else if (e.key === 'Enter' && !results && isQuestion(typed)) {
      e.preventDefault()
      entered.current = typed
    } else if (e.key === 'Enter' && all[active]) {
      e.preventDefault()
      void open(all[active]!)
    }
  }

  // Escape closes; Tab cycles through the panel's own controls, so focus never slips behind it (a modal's contract).
  const onPanelKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // A dialog an answer opened is outside the panel, and takes its own keys.
    if (!e.currentTarget.contains(e.target as Node)) return
    if (e.key === 'Escape') {
      // Dialogs and popovers listen on window: unstopped, this Escape would also close (or answer "no" to) what is under Search.
      e.stopPropagation()
      return close()
    }
    if (e.key !== 'Tab') return
    const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('input, button:not([tabindex="-1"])')]
    const at = stops.indexOf(document.activeElement as HTMLElement)
    e.preventDefault()
    stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus()
  }

  const moreThings = limit.things === FIRST && things.length > 0 && display !== null && (display.found.more.some((g) => g !== 'hours') || [display.found.pages, display.found.files, display.found.windows].some((g) => g.length > FIRST))
  const moreHours = limit.hours === FIRST && display !== null && (display.found.more.includes('hours') || display.found.hours.length > FIRST)
  const tile = (icon: ReactNode) => <span className="search-tile">{icon}</span>
  const thing = (site: string | null, id: string | null, name?: string | null) => tile(site ? <SiteIcon site={site} /> : <AppIcon id={id} name={name ?? undefined} />)
  const row = (r: Row) => {
    const pick = { selected: r === all[active], onHover: () => setActiveKey(r.key) }
    if ('time' in r) return <TimeFound key={r.key} t={r.time} {...pick} onOpen={() => void open(r)} onDays={(d) => (setDays(d), input.current?.focus())} onOpenDate={(unit, date) => (close(), onOpenDate(unit, date))} />
    const [icon, name, sub, end] =
      'ask' in r
        ? [tile(<Icon name="ask" size={16} />), `Ask “${r.ask}”`]
        : 'part' in r
          ? [thing(r.part.site, r.part.app_id, r.part.app_name), r.part.name, r.part.last_ms === null ? undefined : `${r.part.site ? siteName(r.part.site, r.part.url) : r.part.app_name} · ${seenAt(r.part.last_ms)}`, <>{duration(r.part.ms)}{r.part.app_name === null && <Icon name="chevron-right" size={14} />}</>]
          : 'hour' in r
            ? [tile(<Icon name="today" />), `${hourLabel(r.hour.start_wall_ms)} · ${r.hour.title ?? r.hour.summary ?? 'Hour'}`, `Hour · ${seenAt(r.hour.start_wall_ms).split(',')[0]}`]
            : 'recent' in r
              ? [thing(r.recent.site, r.recent.app.id, r.recent.app.name), r.recent.title, `${r.recent.site ? siteName(r.recent.site, r.recent.url) : r.recent.app.name} · ${clock(r.recent.last_ms)}`]
              : [thing(r.item.url && siteOf(r.item.url), r.item.app_id, r.item.app_name), r.item.title, `${r.item.kind === 'page' ? siteName(siteOf(r.item.url!), r.item.url) : `${KIND[r.item.kind]} in ${r.item.app_name ?? r.item.app_id}`} · ${seenAt(Math.max(r.item.last_wall_ms, ...r.item.seen_in.map((h) => h.hour_start_wall_ms)))}`]
    return <SearchResult key={r.key} icon={icon} title={name} meta={sub} end={end} {...pick} onClick={() => void open(r)} />
  }

  // Beside the page: a dialog may be holding that still.
  return createPortal(
    <div className={`scrim search-scrim${closing ? ' closing' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="search-panel" role="dialog" aria-modal="true" aria-label="Search" onKeyDown={onPanelKey}>
        <div className="search-field">
          {asked === null ? <Icon name="search" size={20} /> : <IconButton icon="chevron-left" label="Back" onClick={back} />}
          <span className="search-typed">
            <input ref={input} placeholder={asked === null ? 'Search everything you saw' : 'Ask a follow-up'} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} aria-label={asked === null ? 'Search everything you saw' : 'Ask a follow-up'} />
            {rest && (
              <span className="search-rest" aria-hidden="true">
                <span>{text}</span>
                {rest}
                <kbd>tab</kbd>
              </span>
            )}
          </span>
        </div>
        {command && <div className="search-results">
          <SearchResult icon={tile(<Icon name="chevron-right" />)} title={other.word === 'individual' ? 'Switch to Individual' : 'Switch to Enterprise'} meta="Choose whether to bring your history" end={<kbd>Enter</kbd>} selected onHover={() => {}} onClick={command} />
        </div>}
        {asked !== null && (
          <div className="search-answer">
            <Thread exchanges={aside} onOpenHour={(at) => (close(), onOpenHour(at))} />
          </div>
        )}
        <div className={`search-results${stale ? ' stale' : ''}`} ref={list} hidden={asked !== null || !!command} aria-busy={!!typed && !results && !error}>
          {highlight && <span className="search-highlight" style={{ transform: `translateY(${highlight.top}px)`, height: highlight.height }} />}
          {!typed && recents.length > 0 && (
            <div className="search-group">
              <h2 className="section-label">Recent</h2>
              {recents.map(row)}
            </div>
          )}
          {typed && error && <p className="search-note">Search isn’t available right now. Try again in a moment.</p>}
          {missing && (
            <div className="search-none" role="status">
              <p>{other.word === 'enterprise' ? 'Switch to Enterprise' : 'Switch to Individual'}</p>
              <p className="search-note">{other.word === 'enterprise'
                ? 'First, open Daylens Enterprise on this computer. Your firm can give you the download link.'
                : 'First, open personal Daylens on this computer.'}</p>
            </div>
          )}
          {!missing && results && found.length + things.length + hours.length === 0 && !askFirst && (
            <div className="search-none">
              <p>Nothing you saw matches “{typed}”.</p>
            </div>
          )}
          {display?.found.looser && things.length + hours.length > 0 && <p className="search-note">Closest matches</p>}
          {askFirst && ask.length > 0 && <div className="search-group">{ask.map(row)}</div>}
          {found.length > 0 && (
            <div className="search-group">
              {found.slice(0, 1).map(row)}
              {found.length > 1 && <h2 className="section-label">{display!.time!.rows[0]!.app_name === null ? 'Sites' : display!.time!.site ? 'Pages' : 'Files and windows'}</h2>}
              {found.slice(1).map(row)}
            </div>
          )}
          {things.length > 0 && (
            <div className="search-group">
              <h2 className="section-label">Pages, files and windows</h2>
              {things.map(row)}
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
              {hours.map(row)}
              {moreHours && (
                <Button kind="quiet" className="search-more" onClick={() => more('hours')}>
                  Show more
                </Button>
              )}
            </div>
          )}
          {!askFirst && ask.length > 0 && <div className="search-group">{ask.map(row)}</div>}
        </div>
        {last && (
          <div className="search-foot">
            {last.state === 'answering' && (
              <Button kind="quiet" onClick={() => stop(last.id)}>
                Stop
              </Button>
            )}
            <Button className="search-to-chat" onClick={() => (void openChat(last.chat_id), chat!.show(), close())}>
              Open in Chat
            </Button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
