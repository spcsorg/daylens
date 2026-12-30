// A conversation: each question on the right, and under it what was looked up, the answer and what it rests on.
import { Fragment, memo, useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import type { ChatSource, Exchange } from '../../../../shared/chat.ts'
import { CONTACT_EMAIL } from '../../../../shared/contact.ts'
import { act, useQuery } from '../../lib/api.ts'
import { clock } from '../../lib/format.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { pulse } from '../../ui/motion.ts'
import { useToast } from '../../ui/overlays.tsx'
import { errorText } from '../../ui/status.tsx'
import { AppIcon, openThing, SiteIcon } from '../../ui/records.tsx'
import { SessionCard } from './Agents.tsx'
import { Fix } from './ChooseAi.tsx'
import { ChatIcon, Logo } from './icons.tsx'
import { PageCard } from './PageCard.tsx'
import { TimeCard, type TimeSource } from './TimeCard.tsx'
import { Rows } from './Rows.tsx'
import { firstOf, retry, set, useChat, type Live } from './store.ts'
import { answeredBy, dates, harnessOf, inTurn, NAME, needsYou, problem, seconds, sourceTitle, steps, when, workedFor } from './words.ts'

export function Thread({ exchanges, waiting, onOpenHour }: { exchanges: Exchange[]; waiting?: { question: string; onEdit: () => void }; onOpenHour: (start: number) => void }) {
  const { live } = useChat()
  // More of the conversation is below what shows.
  const [below, setBelow] = useState(false)
  // Following the very end, once asked to, instead of stopping at the question.
  const toEnd = useRef(false)
  const scroller = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  // Follow the newest words as they come, until the person scrolls up to read.
  const pinned = useRef(true)
  const lastTop = useRef(0)
  const count = exchanges.length
  // As far as following goes from where they are: the question stays in sight, so a long answer is read from its start.
  const foot = (from = 0) => {
    const el = scroller.current!
    const end = el.scrollHeight - el.clientHeight
    if (toEnd.current) return end
    const turn = [...inner.current!.querySelectorAll<HTMLElement>('.chat-turn')].at(-1)
    let at = Math.min(end, Math.max(from, (turn?.offsetTop ?? 0) - inner.current!.offsetTop - 28))
    // A card after the answer is never left cut off at the composer: one that fits is brought up whole, once it lands.
    for (const card of turn?.querySelectorAll<HTMLElement>(':scope > :is(.chat-page, .chat-rows, .chat-cards)') ?? []) {
      const top = card.offsetTop
      const bottom = top + card.offsetHeight + 12
      const fits = bottom - top + 12 <= el.clientHeight
      const waiting = card.getAnimations().some((a) => Number(a.currentTime) < Number(a.effect!.getTiming().delay))
      if (fits && !waiting && top < at + el.clientHeight && bottom > at + el.clientHeight) at = Math.min(end, bottom - el.clientHeight)
    }
    return at
  }
  const follow = () => {
    const el = scroller.current!
    const to = foot(el.scrollTop)
    if (pinned.current && el.scrollTop < to) el.scrollTo({ top: to, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' })
  }
  useLayoutEffect(() => {
    pinned.current = true
    toEnd.current = false
    scroller.current!.scrollTo({ top: foot() })
  }, [count])
  const look = () => {
    const el = scroller.current!
    // On its way there already, it needs no button.
    setBelow(!(pinned.current && toEnd.current) && el.scrollHeight - el.clientHeight - el.scrollTop > 80)
  }
  // A layout effect, so it stops with the screen: a plain one is cleaned up later, and could still fire once the thread is gone.
  useLayoutEffect(() => {
    const watch = new ResizeObserver(() => (follow(), look()))
    watch.observe(inner.current!)
    watch.observe(scroller.current!)
    return () => watch.disconnect()
  }, [])
  const last = exchanges.at(-1)
  return (
    <>
      <div
        className="chat-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          if (foot() - el.scrollTop < 48) pinned.current = true
          else if (el.scrollTop < lastTop.current) pinned.current = toEnd.current = false
          lastTop.current = el.scrollTop
          look()
        }}
      >
        {/* What the person opens grows where it is: the view doesn't follow it. */}
        <div className="chat-thread" ref={inner} onAnimationStart={(e) => e.animationName === 'chat-land' && follow()} onClickCapture={(e) => (e.target as Element).closest('[aria-expanded]') && (pinned.current = false)}>
          {exchanges.map((x) => x.previous ? (
            <div className="chat-turn" key={x.id}>
              <div className={x.previous.role === 'user' ? 'chat-question' : 'chat-answer'} style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                <small className="muted">{x.previous.role === 'instructions' ? 'Saved instructions' : x.previous.role === 'user' ? 'You' : 'Daylens 1'} · {new Date(x.asked_ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}{x.previous.rating ? (x.previous.rating === 'up' ? ' · Helpful' : ' · Not helpful') : ''}</small>
                <div>{x.question || x.answer}</div>
              </div>
            </div>
          ) : (
            <Turn key={x.id} x={x} live={live.get(x.id)} last={x === last} onOpenHour={onOpenHour} />
          ))}
          {waiting && (
            <div className="chat-question chat-waiting">
              {waiting.question}
              <button type="button" className="chat-icon-btn" title="Edit" aria-label="Edit the waiting question" onClick={waiting.onEdit}>
                <Icon name="x" size={14} />
              </button>
            </div>
          )}
        </div>
        <p className="visually-hidden" role="status">
          {last?.state === 'answering' ? 'Answering' : last?.state === 'answered' ? last.answer : last && problem(last)}
        </p>
      </div>
      <div className="chat-end">
        {below && (
          <button
            type="button"
            className="chat-to-end"
            title="Scroll to end"
            aria-label="Scroll to end"
            onClick={() => {
              pinned.current = toEnd.current = true
              follow()
            }}
          >
            <Icon name="chevron-down" size={16} />
          </button>
        )}
      </div>
    </>
  )
}

function Turn({ x, live, last, onOpenHour }: { x: Exchange; live: Live | undefined; last: boolean; onOpenHour: (start: number) => void }) {
  const text = live?.text ?? x.answer ?? ''
  const sources = live?.sources ?? x.sources
  const [time, setTime] = useState<TimeSource | null>(null)
  const open = useOpen(onOpenHour, setTime)
  const carded = (s: ChatSource) => s.kind === 'agent' && needsYou(s.status)
  const sessions = x.state === 'answered' ? sources.filter(carded) : []
  // Only what is written while it is on screen moves: coming back to an answer finds it there.
  const fresh = useRef(false)
  if (live) fresh.current = true
  // When the answer's next word would appear. What follows the answer waits for its last.
  const due = useRef({ at: 0 })
  const after = useRef<number | null>(null)
  after.current = live ? null : (after.current ?? Math.max(0, due.current.at - performance.now()))
  return (
    <article className={`chat-turn${fresh.current ? ' fresh' : ''}`} style={{ '--after': `${after.current ?? 0}ms` } as CSSProperties}>
      <div className="chat-question">{x.question}</div>
      <Work x={x} live={live} writing={text !== ''} />
      {text && <Answer text={text} sources={sources} fresh={fresh.current} due={due.current} onOpen={open} />}
      {(x.state === 'answered' || x.state === 'stopped') && x.lookups.some((l) => l.tool === 'make_page') && <PageCard id={x.id} />}
      {sessions.length > 0 && (
        <div className="chat-cards">
          {sessions.map((s) => s.kind === 'agent' && <SessionCard key={s.session_id} s={s} />)}
        </div>
      )}
      {x.state === 'answered' && <Commits id={x.id} />}
      {x.state !== 'answering' && <Sources sources={sources} shownAbove={x.state === 'answered' ? carded : null} onOpen={open} />}
      <Ending x={x} last={last} />
      {time && <TimeCard id={x.id} s={time} onClose={() => setTime(null)} />}
    </article>
  )
}

/** Each lookup on a line of its own as it happens, folded into how long it took once the answer starts. */
function Work({ x, live, writing }: { x: Exchange; live: Live | undefined; writing: boolean }) {
  const [shown, setShown] = useState(false)
  const lookups = live?.lookups ?? x.lookups
  const lines = steps(lookups, !!live && !writing)
  const took = useRef<number | null>(null)
  if (live && writing) took.current ??= Date.now() - live.since
  if (live && !writing) took.current = null
  const folded = !live || writing
  // Stopped or failed before a word: what happened is said below, once.
  if (!live && !x.answer) return null
  if (!folded && lines.length === 0) return <div className="chat-steps"><Line key="thinking" said="Thinking" live /></div>
  const worked = workedFor(took.current ?? x.worked_ms)
  return (
    <>
      {folded && x.state !== 'stopped' && lines.length > 0 && worked && (
        <button type="button" className="chat-worked" aria-expanded={shown} onClick={() => setShown(!shown)}>
          {worked}
          <Icon name="chevron-right" size={12} />
        </button>
      )}
      <div className="chat-fold" data-open={!folded || shown || undefined}>
        <div className="chat-steps">
          {lines.map((l, i) => (
            <Line key={i} {...l} />
          ))}
        </div>
      </div>
    </>
  )
}

function Line({ icon, said, live }: { icon?: 'calendar' | 'search' | 'agents' | 'apps'; said: string; live: boolean }) {
  return (
    <div className="chat-step" data-live={live || undefined}>
      {icon && (icon === 'agents' ? <ChatIcon name="agents" size={14} /> : <Icon name={icon} size={14} />)}
      <span data-said={said}>{said}</span>
    </div>
  )
}

/** The answer as it stands. Words already on screen never move or draw again; new ones fade in where they belong. */
const Answer = memo(function Answer({ text, sources, fresh, due, onOpen }: { text: string; sources: ChatSource[]; fresh: boolean; due: { at: number }; onOpen: (s: ChatSource) => void }) {
  // Each word's wait is settled once: drawing it again must not cut short the ones still to appear.
  const waits = useRef<number[]>([])
  const wait = (n: number) => (waits.current[n] ??= inTurn(due, performance.now()))
  let at = 0
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean)
  const parts = lines.map((l) => l.replace(/^- ?/, '')).map((p) => p.split(/(\[\d+\]|\s+(?!\[\d))/).map((w) => w.replace(/\s+$/, (s) => (w.trim() ? '' : s))).filter(Boolean))
  return (
    <div className="chat-answer">
      {parts.map((words, i) => {
        const point = lines[i]!.startsWith('-')
        // The work a point is about, up to its colon; taken as that before the colon arrives, so nothing shifts when it does.
        const colon = words.findIndex((w) => w.endsWith(':'))
        const named = !point ? 0 : colon >= 0 ? colon + 1 : words.length < 10 ? words.length : 0
        return (
        <p key={i} data-point={point || undefined} style={fresh ? ({ '--wait': `${wait(at)}ms` } as CSSProperties) : undefined}>
          {words.map((w, j) => {
            const n = at++
            const delay = fresh ? { animationDelay: `${wait(n)}ms` } : undefined
            const cite = /^\[(\d+)\]$/.exec(w)
            const s = cite && sources[Number(cite[1]) - 1]
            if (s)
              return (
                <Fragment key={n}>
                  {/* A word joiner keeps the number on the line of the word it follows, which only works for text: a real button breaks the line. */}
                  {'\u2060'}
                  <span role="button" tabIndex={0} className="chat-cite" style={delay} title={sourceTitle(s)} aria-label={`Source ${cite[1]}: ${sourceTitle(s)}`} onClick={() => onOpen(s)} onKeyDown={(e) => e.key === 'Enter' && onOpen(s)}>
                    {cite[1]}
                  </span>
                  {'\u2060'}
                </Fragment>
              )
            return <span key={n} className={j < named ? 'chat-named' : undefined} style={delay}>{w}</span>
          })}
        </p>
        )
      })}
    </div>
  )
})

function useOpen(onOpenHour: (start: number) => void, onTime: (s: TimeSource) => void) {
  const toast = useToast()
  const hour = useRef(onOpenHour)
  hour.current = onOpenHour
  // The same function each time, so an answer already on screen isn't drawn again while another is written.
  return useCallback(async (s: ChatSource) => {
    const onOpenHour = hour.current
    if (s.kind === 'hour') return onOpenHour(s.hour_start_ms)
    if (s.kind === 'time') return onTime(s)
    if (s.kind === 'agent') return set({ tab: 'agents', agent: s.session_id })
    // A window's app is gone from the record's names only if it was deleted since; the hour it was in still opens.
    if (s.kind !== 'page' && !s.app_id) return s.at_ms === null ? undefined : onOpenHour(new Date(s.at_ms).setMinutes(0, 0, 0))
    const said = await openThing(s.kind === 'page' ? { url: s.url, app_id: '', app_name: '', title: s.title } : { url: null, app_id: s.app_id!, app_name: s.app ?? 'the app', title: s.title })
    if (said) toast(said)
  }, [toast, onTime])
}

function SourceIcon({ s }: { s: ChatSource }) {
  if (s.kind === 'agent') return <Logo of={harnessOf(s.agent)} />
  if (s.kind === 'hour') return <Icon name="calendar" />
  if (s.kind === 'time') return s.site ? <SiteIcon site={s.site} size={18} /> : <AppIcon id={s.app_id} name={s.title} size={18} />
  if (s.kind === 'page') return <SiteIcon site={URL.parse(s.url)?.hostname.replace(/^www\./, '') ?? s.title} size={18} />
  return <AppIcon id={s.app_id} name={s.app ?? s.title} size={18} />
}

/** What went into the code, for a question about what shipped: read here, never by the AI. */
function Commits({ id }: { id: number }) {
  const { data } = useQuery({ q: 'chat_commits', exchange_id: id })
  if (!data?.length) return null
  return (
    <Rows
      label="Commits"
      most={6}
      rows={data.map((c) => (
        <>
          <ChatIcon name="commit" />
          <span className="chat-source-title">
            {c.subject}
            <span className="chat-source-where">{c.project}</span>
          </span>
          <span className="chat-source-at">{when(c.at_ms)}</span>
        </>
      ))}
    />
  )
}

/** What the answer cites, by its number there, but for what a card above it already opens. */
function Sources({ sources, shownAbove, onOpen }: { sources: ChatSource[]; shownAbove: ((s: ChatSource) => boolean) | null; onOpen: (s: ChatSource) => void }) {
  const listed = sources.map((s, i) => ({ s, n: i + 1 })).filter(({ s }) => !shownAbove?.(s))
  if (listed.length === 0) return null
  return (
    <Rows
      label="Sources"
      most={3}
      rows={listed.map(({ s, n }) => {
        const at = s.kind === 'time' ? dates(s.from, s.to) : s.kind === 'hour' ? when(s.hour_start_ms) : s.at_ms && when(s.at_ms)
        return (
          <button type="button" onClick={() => onOpen(s)}>
            <span className="chat-source-n">{n}</span>
            <SourceIcon s={s} />
            <span className="chat-source-title">{sourceTitle(s)}</span>
            {at && <span className="chat-source-at">{at}</span>}
          </button>
        )
      })}
    />
  )
}

/** What a finished answer offers, or why there isn't one and what to do about it. */
function Ending({ x, last }: { x: Exchange; last: boolean }) {
  const { harnesses, pick } = useChat()
  const toast = useToast()
  if (x.state === 'answering') return null
  const canRetry = last && !!pick && (pick.harness === 'daylens') === (x.harness === 'daylens')
  const other = harnesses?.find((h) => (h.id === 'daylens') === (x.harness === 'daylens') && h.id !== x.harness && h.state === 'ready' && h.models.length > 0)
  const again = (other?: ReturnType<typeof firstOf>) => void retry(x, other).catch((err: Error) => toast({ text: errorText(err.message), error: true }))
  // The person writes it and sends it themselves: the answer is their private record, so none of it is filled in.
  // The address always shows: Windows can say an email app opened when none did.
  const report = () => {
    void act({ a: 'report_answer' })
    const copy = () => void navigator.clipboard.writeText(CONTACT_EMAIL).catch(() => toast({ text: `Couldn’t copy. Write to ${CONTACT_EMAIL}`, error: true }))
    toast({ text: `Write to ${CONTACT_EMAIL}`, action: { label: 'Copy', run: copy } })
  }
  const retryButton = canRetry && <Button onClick={() => again()}>Retry</Button>
  const useOther = last && other && <Button onClick={() => again(firstOf(other))}>Use {NAME[other.id]}</Button>
  const reportButton = (
    <button type="button" className="chat-icon-btn" title="Report" aria-label="Report" onClick={report}>
      <ChatIcon name="report" size={15} />
    </button>
  )
  if (x.state === 'stopped')
    return (
      <div className="chat-ending">
        <span>Stopped{x.worked_ms !== null && ` after ${seconds(x.worked_ms)}`}</span>
        {retryButton}
        {x.answer && reportButton}
      </div>
    )
  if (x.state !== 'answered') {
    // One a firm no longer picks can't be signed in to; asking again goes to the one it did.
    const fixable = x.harness !== 'daylens' && harnesses?.some((h) => h.id === x.harness) !== false && (x.state === 'signed_out' || x.state === 'not_installed')
    return (
      <div className="chat-card" role="alert">
        <Logo of={x.harness} size={24} />
        <span className="chat-card-text">
          <span className="chat-card-title">{problem(x)}</span>
        </span>
        {last && fixable ? <Fix h={{ id: x.harness, state: x.state as 'signed_out' }} onReady={() => again()} /> : !['off', 'not_on', 'too_long', 'not_isolated'].includes(x.state) && retryButton}
        {x.state !== 'off' && x.state !== 'changed' && useOther}
      </div>
    )
  }
  const copy = (e: React.MouseEvent<HTMLButtonElement>) => {
    const button = e.currentTarget
    void navigator.clipboard.writeText((x.answer ?? '').replace(/\s?\[\d+\]/g, '')).then(
      () => pulse(button),
      () => toast({ text: 'Couldn’t copy the answer.', error: true }),
    )
  }
  return (
    <div className="chat-ending">
      <button type="button" className="chat-icon-btn" title="Copy" aria-label="Copy" onClick={copy}>
        <Icon name="copy" size={15} />
      </button>
      {canRetry && (
        <button type="button" className="chat-icon-btn" title="Retry" aria-label="Retry" onClick={() => again()}>
          <ChatIcon name="retry" size={15} />
        </button>
      )}
      {reportButton}
      <span className="chat-by">{[answeredBy(x, harnesses, pick), clock(x.asked_ms + (x.worked_ms ?? 0))].filter(Boolean).join(' · ')}</span>
      {x.outdated && <span className="chat-by">An hour it used was corrected</span>}
    </div>
  )
}
