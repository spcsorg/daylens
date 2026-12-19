// Agents: today's Claude Code and Codex sessions, the stuck ones first, each with a note another agent can pick it up from.
import { useLayoutEffect } from 'react'
import type { AgentSessionRow, AgentStatus } from '../../../../shared/agents.ts'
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

function Session({ s }: { s: AgentSessionRow }) {
  const toast = useToast()
  const copy = () =>
    navigator.clipboard.writeText(s.note).then(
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
      </div>
      <CopyButton copy={copy} label={`Copy pickup note for ${s.project ?? s.agent}`}>
        Copy pickup note
      </CopyButton>
    </div>
  )
}

export function Agents({ onMark }: { onMark: (name: string) => void }) {
  const { data, error, current } = useQuery({ q: 'agents' }, { live: true })
  useLayoutEffect(() => {
    if (current) onMark('agents_painted')
  }, [current, data, onMark])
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
                    <Session key={`${s.agent}|${s.session_id}`} s={s} />
                  ))}
                </section>
              )
            )
          })}
      </div>
    </>
  )
}
