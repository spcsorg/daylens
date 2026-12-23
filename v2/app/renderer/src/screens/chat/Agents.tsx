// The person's coding agents, inside Chat: where each stands, and what picks it up again.
import { useEffect, useLayoutEffect, useState } from 'react'
import type { AgentSessionRow, AgentsResults, ShippedRow } from '../../../../shared/agents.ts'
import type { ChatSource } from '../../../../shared/chat.ts'
import { act, useQuery } from '../../lib/api.ts'
import { clock } from '../../lib/format.ts'
import { Button, CopyButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { ChatIcon, Logo } from './icons.tsx'
import { set, useChat } from './store.ts'
import { harnessOf, needsYou, sessionTitle, standing } from './words.ts'

const NEED = { usage_limit: 0, waiting_on_you: 1, stalled: 2 } as Record<string, number>

function useSessions() {
  // Time alone moves a session on (a working turn goes quiet, a limit resets), so it reads again when the next row changes.
  const [at, setAt] = useState<number>()
  const q = useQuery({ q: 'agents' }, { live: true, at })
  useEffect(() => setAt(q.data?.length ? Math.min(...q.data.map((s) => s.changes_ms)) : undefined), [q.data])
  return { ...q, at }
}

const facts = (s: AgentSessionRow) => ({ status: s.status, at_ms: s.stopped_ms ?? s.last_ms, resets_ms: s.until_ms })

export function AgentList() {
  const { agent } = useChat()
  const { data } = useSessions()
  if (!data?.length) return null
  const need = data.filter((s) => needsYou(s.status)).sort((a, b) => NEED[a.status]! - NEED[b.status]! || b.last_ms - a.last_ms)
  const groups: [string, AgentSessionRow[]][] = [
    ['Needs you', need],
    ['Working', data.filter((s) => s.status === 'working')],
    ['Finished', data.filter((s) => s.status === 'finished')],
  ]
  const shown = groups.flatMap(([, rows]) => rows)
  const current = shown.find((s) => s.session_id === agent) ?? shown[0]
  return (
    <div className="chat-list">
      {groups.map(
        ([label, rows]) =>
          rows.length > 0 && (
            <section key={label} aria-label={label}>
              <h2 className="chat-day">{label}</h2>
              {rows.map((s) => (
                <button key={`${s.agent}|${s.session_id}`} type="button" className="chat-agent" aria-current={s === current || undefined} onClick={() => set({ agent: s.session_id })}>
                  <Logo of={harnessOf(s.agent)} size={20} />
                  <span className="chat-card-text">
                    <span className="chat-card-title">{sessionTitle(s)}</span>
                    <span className={`chat-card-detail${needsYou(s.status) ? ' needs' : ''}`}>{standing(facts(s))}</span>
                  </span>
                </button>
              ))}
            </section>
          ),
      )}
    </div>
  )
}

function story(s: AgentSessionRow): string {
  const at = clock(s.stopped_ms ?? s.last_ms)
  if (s.status === 'usage_limit') return `It stopped at its usage limit at ${at}.${s.until_ms === null ? '' : ` The limit ${s.until_ms > Date.now() ? 'resets' : 'reset'} at ${clock(s.until_ms)}.`}`
  if (s.status === 'waiting_on_you') return `It stopped at ${at} and is waiting for you.`
  if (s.status === 'stalled') return `It was in the middle of a turn and has done nothing since ${at}.`
  if (s.status === 'working') return `It is working now, last active at ${at}.`
  return `It finished at ${at}.`
}

const UNAVAILABLE = { git: 'Git isn’t installed, so its commits can’t be shown.', folder: 'Its folder can’t be found, so its commits can’t be shown.', unreadable: 'Its commits couldn’t be read.' }

export function Agent({ onAsk }: { onAsk: (text: string) => void }) {
  const { agent } = useChat()
  const { data, error, current, at } = useSessions()
  // Commits come after the session is on screen: reading them runs git.
  const { data: shipped } = useQuery(current && data ? { q: 'shipped' } : null, { live: true, at })
  const order = data && [...data].sort((a, b) => Number(needsYou(b.status)) - Number(needsYou(a.status)) || (NEED[a.status] ?? 3) - (NEED[b.status] ?? 3) || Number(b.status === 'working') - Number(a.status === 'working') || b.last_ms - a.last_ms)
  const s = order?.find((x) => x.session_id === agent) ?? order?.[0]
  if (!s)
    return (
      <section className="chat-main" data-empty>
        {(error || current) && <p className="chat-nothing">{error ? 'Agent sessions couldn’t be loaded.' : data === null ? 'Reading agent sessions is off on this computer.' : 'No agent sessions today.'}</p>}
      </section>
    )
  const work: ShippedRow | undefined = shipped?.[`${s.agent}|${s.session_id}`]
  return (
    <section className="chat-main">
      <div className="chat-scroll">
        <article className="chat-thread chat-session" key={s.session_id}>
          <header>
            <Logo of={harnessOf(s.agent)} size={36} />
            <div className="chat-card-text">
              <h1>{sessionTitle(s)}</h1>
              <p>
                {s.project}
                {s.branch && (
                  <>
                    <ChatIcon name="branch" size={14} />
                    <span>{s.branch}</span>
                  </>
                )}
              </p>
            </div>
            <span className={`chat-pill${needsYou(s.status) ? ' needs' : ''}`}>{standing(facts(s))}</span>
          </header>
          <div className="chat-session-actions">
            <Reopen agent={s.agent} id={s.session_id} kind="primary" />
            <Copy note={work?.note ?? s.note} />
            <Button onClick={() => onAsk(`What did the ${sessionTitle(s).toLowerCase()} session get done, and what’s left?`)}>
              <Icon name="ask" size={14} />
              Ask about this
            </Button>
          </div>
          <div className="chat-note">
            <h2>Pickup note</h2>
            <p>{`${s.agent}${s.client ? `, started in ${s.client}` : ''}. ${story(s)}`}</p>
            {work && 'unavailable' in work && <p>{UNAVAILABLE[work.unavailable]}</p>}
          </div>
          {work && 'commits' in work && work.commits.length > 0 && (
            <ul className="chat-sources" aria-label="Commits">
              {work.commits.map((c, i) => (
                <li key={i}>
                  <ChatIcon name="commit" />
                  <span className="chat-source-title">{c.subject}</span>
                  <span className="chat-source-at">{clock(c.at_ms)}</span>
                </li>
              ))}
            </ul>
          )}
        </article>
      </div>
    </section>
  )
}

function Copy({ note }: { note: string }) {
  const toast = useToast()
  const copy = () =>
    navigator.clipboard.writeText(note).then(
      () => true,
      () => {
        toast({ text: 'Couldn’t copy the pickup note.', error: true })
        return false
      },
    )
  return <CopyButton copy={copy}>Copy pickup note</CopyButton>
}

const NOT_OPENED: Record<string, string> = { agent_gone: 'That session isn’t in your record anymore.', agent_no_folder: 'The folder it ran in isn’t there anymore.' }

function Reopen({ agent, id, kind }: { agent: string; id: string; kind?: 'primary' }) {
  const toast = useToast()
  const reopen = async () => {
    const r = await act({ a: 'agent_open', agent, session_id: id })
    if (!r.ok) toast({ text: NOT_OPENED[r.error] ?? `Couldn’t open ${agent}. Copy the pickup note instead.`, error: true })
  }
  return (
    <Button kind={kind} onClick={() => void reopen()}>
      {kind && <Icon name="open" size={14} />}
      Open in {agent}
    </Button>
  )
}

/** A session an answer cites that needs the person: where it stands now, and one click back into it. */
export function SessionCard({ s }: { s: Extract<ChatSource, { kind: 'agent' }> }) {
  const { data } = useQuery({ q: 'agents' })
  const now = (data as AgentsResults['agents'])?.find((r) => r.session_id === s.session_id)
  const at = now ? facts(now) : s
  return (
    <div className="chat-card">
      <Logo of={harnessOf(s.agent)} size={24} />
      <button type="button" className="chat-card-text" onClick={() => set({ tab: 'agents', agent: s.session_id })}>
        <span className="chat-card-title">{sessionTitle(s)}</span>
        <span className={`chat-card-detail${needsYou(at.status) ? ' needs' : ''}`}>{standing(at)}</span>
      </button>
      <Reopen agent={s.agent} id={s.session_id} />
    </div>
  )
}
