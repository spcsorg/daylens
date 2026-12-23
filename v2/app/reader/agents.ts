// The agent sessions a person drove today, and any from the last day still unfinished, from the record's agent tables,
// with the status and pickup note get_agent_work gives, and what each committed.
import { projectName } from '../../capture/agents/project.ts'
import { agentName, changesAt, clientName, pickupNote, sessionStates, type SessionState } from '../../retrieval/agentStatus.ts'
import { sessionCommits, type Shipped } from '../../retrieval/commits.ts'
import type { AgentSessionWork } from '../../retrieval/reader.ts'
import type { AgentSessionRow, AgentsQuery, AgentsResults } from '../shared/agents.ts'
import { dateOf, startOf, type Handlers, type Sources } from './queries.ts'

const DAY_MS = 86_400_000

function sessions({ record, finder }: Sources, now: number): { s: AgentSessionWork; st: SessionState }[] | null {
  const today = startOf(dateOf(now))
  const work = finder.agentWork(Math.max(now - DAY_MS, record.cutoff() ?? 0), now)
  if (work === null) return null
  const states = sessionStates(work, now)
  // A script's or another agent's session isn't one the person runs; a subagent's work shows in its session's status.
  return work
    .map((s) => ({ s, st: states.get(s)! }))
    .filter(({ s, st }) => s.origin === 'interactive' && (st.status !== 'finished' || st.last_activity_wall_ms >= today))
}

export const agents: Handlers<Extract<AgentsQuery, { q: 'agents' | 'agent_resume' }>> = {
  agent_resume: ({ record, finder }, q) => {
    const now = record.now()
    const work = finder.agentWork(record.cutoff() ?? 0, now) ?? []
    const s = work.find((w) => w.session_id === q.session_id && agentName(w.agent) === q.agent)
    return s ? { session_id: s.root_session_id, dir: s.project_dir, note: pickupNote(s, sessionStates(work, now).get(s)!, now) } : null
  },
  agents: (src) => {
    const now = src.record.now()
    const midnight = startOf(dateOf(now), 1)
    return (
      sessions(src, now)
        ?.map(({ s, st }): AgentSessionRow => ({
          agent: agentName(s.agent),
          session_id: s.session_id,
          project: s.project_dir === null ? null : projectName(s.project_dir),
          dir: s.project_dir,
          // What git calls a checkout that is on no branch.
          branch: s.branch === 'HEAD' ? null : s.branch,
          client: clientName(s),
          status: st.status,
          stopped_ms: st.stopped_wall_ms,
          until_ms: st.until_wall_ms,
          last_ms: st.last_activity_wall_ms,
          note: pickupNote(s, st, now),
          // A finished session leaves at midnight, and each of its turns, with its commits, once past the last day.
          changes_ms: Math.min(changesAt(st, now) ?? Infinity, st.status === 'finished' ? midnight : Infinity, Math.min(...s.turns.map((t) => t.end_wall_ms)) + DAY_MS + 1),
        }))
        .sort((a, b) => b.last_ms - a.last_ms) ?? null
    )
  },
}

// One git read per folder and turns, shared by asks that overlap; one that read its commits isn't read again until its
// turns change, and one that couldn't is tried again at the next ask.
const read = new Map<string, Promise<Shipped>>()

/** Asynchronous, outside the reader's queries, so git never holds up a screen. */
export async function shipped(src: Sources): Promise<AgentsResults['shipped']> {
  const now = src.record.now()
  const [list, cutoff] = src.record.read(() => [sessions(src, now), src.record.cutoff() ?? -Infinity] as const)
  if (list === null) return null
  const keys = new Set<string>()
  const rows = await Promise.all(
    list.map(async ({ s, st }) => {
      // A turn that began before the retention period counts from where it begins.
      const turns = s.turns.map((t) => ({ start_wall_ms: Math.max(t.start_wall_ms, cutoff), end_wall_ms: t.end_wall_ms }))
      const key = JSON.stringify([s.project_dir, turns.map((t) => [t.start_wall_ms, t.end_wall_ms])])
      keys.add(key)
      const p = read.get(key) ?? sessionCommits(s.project_dir, turns)
      read.set(key, p)
      const r = await p
      if (!('commits' in r) && read.get(key) === p) read.delete(key)
      return [`${agentName(s.agent)}|${s.session_id}`, { ...r, note: pickupNote(s, st, now, 'commits' in r ? r.commits : []) }] as const
    }),
  )
  for (const k of read.keys()) if (!keys.has(k)) read.delete(k)
  return Object.fromEntries(rows)
}
