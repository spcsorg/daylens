// The person's coding agents, inside Chat: where each stands, and what picks it up again.
import type { AgentSessionRow, AgentsResults, ShippedRow } from '../../../../shared/agents.ts'
import type { ChatSource } from '../../../../shared/chat.ts'
import { act, useQuery } from '../../lib/api.ts'
import { clock } from '../../lib/format.ts'
import { Button, CopyButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { useSessions, type Sessions } from './badge.ts'
import { ChatIcon, Logo } from './icons.tsx'
import { Rows } from './Rows.tsx'
import { set, useChat } from './store.ts'
import { harnessOf, needsYou, sessionTitle, standing } from './words.ts'

const facts = (s: AgentSessionRow) => ({ status: s.status, at_ms: s.stopped_ms ?? s.last_ms, resets_ms: s.until_ms })

const none = ({ data, error, current }: Sessions) =>
  error ? 'Agent sessions couldn’t be loaded.' : !current ? null : data === null ? 'Reading agent sessions is off on this computer.' : 'No agent sessions today.'

export function AgentList({ sessions, onPick }: { sessions: Sessions; onPick: () => void }) {
  const { agent, tab } = useChat()
  const { data } = sessions
  if (!data?.length) return <p className="chat-menu-none">{none(sessions)}</p>
  const groups: [string, AgentSessionRow[]][] = [
    ['Needs you', data.filter((s) => needsYou(s.status))],
    ['Working', data.filter((s) => s.status === 'working')],
    ['Finished', data.filter((s) => s.status === 'finished')],
  ]
  const current = tab === 'agents' && (data.find((s) => s.session_id === agent) ?? data[0])
  return (
    <>
      {groups.map(
        ([label, rows]) =>
          rows.length > 0 && (
            <section key={label} aria-label={label}>
              <h2 className="chat-day">{label}</h2>
              {rows.map((s) => (
                <button key={`${s.agent}|${s.session_id}`} type="button" className="chat-agent" aria-current={s === current || undefined} onClick={() => {
                  set({ tab: 'agents', agent: s.session_id })
                  onPick()
                }}>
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
    </>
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
  const sessions = useSessions()
  const { data, current, at } = sessions
  // Commits come after the session is on screen: reading them runs git.
  const { data: shipped } = useQuery(current && data ? { q: 'shipped' } : null, { live: true, at })
  const s = data?.find((x) => x.session_id === agent) ?? data?.[0]
  if (!s)
    return (
      <section className="chat-main" data-empty>
        <p className="chat-nothing">{none(sessions)}</p>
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
            <Rows
              label="Commits"
              most={6}
              rows={work.commits.map((c) => (
                <>
                  <ChatIcon name="commit" />
                  <span className="chat-source-title">{c.subject}</span>
                  <span className="chat-source-at">{clock(c.at_ms)}</span>
                </>
              ))}
            />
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
