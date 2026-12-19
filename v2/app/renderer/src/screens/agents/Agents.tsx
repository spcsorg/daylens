// Agents: today's Claude Code and Codex sessions, the stuck ones first, each with a note another agent can pick it up from.
import { useEffect, useLayoutEffect } from 'react'
import type { AgentSessionRow, AgentStatus, ShippedRow } from '../../../../shared/agents.ts'
import { useQuery } from '../../lib/api.ts'
import { clock } from '../../lib/format.ts'
import { CopyButton } from '../../ui/controls.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { EmptyState } from '../../ui/status.tsx'
import './agents.css'

const GROUPS: [AgentStatus, string][] = [
  ['usage_limit', 'Stopped at a usage limit'],
  ['stalled', 'Stalled'],
  ['waiting_on_you', 'Waiting on you'],
  ['working', 'Working'],
  ['finished', 'Finished'],
]

function where(s: AgentSessionRow): string {
  const at = clock(s.stopped_ms ?? s.last_ms)
  // The group already says it stopped at a limit; when it lifts is what matters.
  if (s.status === 'usage_limit') return s.until_ms === null ? `Stopped at ${at}` : `Limit ${s.until_ms > Date.now() ? 'resets' : 'reset'} at ${clock(s.until_ms)}`
  if (s.status === 'stalled') return `Nothing since ${at}`
  if (s.status === 'waiting_on_you') return `Waiting since ${at}`
  if (s.status === 'working') return `Last active at ${at}`
  return `Finished at ${at}`
}

const UNAVAILABLE = {
  git: 'Git isn’t installed, so its commits can’t be shown.',
  folder: 'Its folder can’t be found, so its commits can’t be shown.',
  unreadable: 'Its commits couldn’t be read.',
}
const SHOWN = 3

function Commits({ r }: { r: ShippedRow }) {
  if ('unavailable' in r) return <span className="agent-row-detail">{UNAVAILABLE[r.unavailable]}</span>
  if (r.commits.length === 0) return null
  return (
    <ul className="agent-commits" aria-label="Commits">
      {r.commits.slice(0, SHOWN).map((c, i) => (
        <li key={i}>
          <span className="agent-commit-subject">{c.subject}</span>
          <span className="agent-commit-time">{`${clock(c.at_ms)}${c.agent ? ', by an agent' : ''}`}</span>
        </li>
      ))}
      {r.commits.length > SHOWN && <li className="agent-commit-time">{`${r.commits.length - SHOWN} more`}</li>}
    </ul>
  )
}

function Session({ s, shipped }: { s: AgentSessionRow; shipped: ShippedRow | undefined }) {
  const toast = useToast()
  const copy = () =>
    navigator.clipboard.writeText(shipped?.note ?? s.note).then(
      () => true,
      () => {
        toast({ text: 'Couldn’t copy the pickup note.', error: true })
        return false
      },
    )
  return (
    <div className="agent-row">
      <div className="agent-row-text">
        <span className="agent-row-name">
          {s.project ?? 'No project folder'}
          {s.branch && <span className="agent-row-branch">{s.branch}</span>}
        </span>
        <span className="agent-row-detail">{`${s.agent}${s.client ? ` in ${s.client}` : ''} · ${where(s)}`}</span>
        {shipped && <Commits r={shipped} />}
      </div>
      <CopyButton copy={copy} label={`Copy pickup note for ${s.project ?? s.agent}`}>
        Copy pickup note
      </CopyButton>
    </div>
  )
}

export function Agents({ onMark }: { onMark: (name: string) => void }) {
  const { data, error, current, refetch } = useQuery({ q: 'agents' }, { live: true })
  // Commits come after the rows are on screen: reading them runs git.
  const { data: shipped, refetch: refetchShipped } = useQuery(current && data ? { q: 'shipped' } : null, { live: true })
  // Time alone moves a session on (working turns stalled, a limit resets), so read again when the next row changes.
  useEffect(() => {
    if (!data?.length) return
    const t = setTimeout(() => {
      refetch()
      refetchShipped()
    }, Math.max(0, Math.min(...data.map((s) => s.changes_ms)) - Date.now()))
    return () => clearTimeout(t)
  }, [data, refetch, refetchShipped])
  useLayoutEffect(() => {
    if (current) onMark('agents_painted')
  }, [current, data, onMark])
  useLayoutEffect(() => {
    if (shipped) onMark('agents_shipped')
  }, [shipped, onMark])
  return (
    <>
      <div className="header">
        <h1 className="title grow">Agents</h1>
      </div>
      <div className="scroll">
        {error && !data && <EmptyState>Agent sessions couldn’t be loaded.</EmptyState>}
        {current && data === null && <EmptyState>Daylens isn’t reading Claude Code and Codex sessions on this computer.</EmptyState>}
        {data?.length === 0 && <EmptyState>Claude Code and Codex sessions you run today show up here.</EmptyState>}
        {data &&
          GROUPS.map(([status, label]) => {
            const rows = data.filter((s) => s.status === status)
            return (
              rows.length > 0 && (
                <section className="agents-group" key={status} aria-label={label}>
                  <h2 className="section-label">{label}</h2>
                  {rows.map((s) => (
                    <Session key={`${s.agent}|${s.session_id}`} s={s} shipped={shipped?.[`${s.agent}|${s.session_id}`]} />
                  ))}
                </section>
              )
            )
          })}
      </div>
    </>
  )
}
