// The agent sessions a person drove today, and any from the last day still unfinished, from the record's agent tables,
// with the status and pickup note get_agent_work gives.
import { agentName, clientName, pickupNote, sessionStates } from '../../retrieval/agentStatus.ts'
import type { AgentSessionRow, AgentsQuery } from '../shared/agents.ts'
import { dateOf, startOf, type Handlers } from './queries.ts'

const DAY_MS = 86_400_000

export const agents: Handlers<AgentsQuery> = {
  agents: ({ record, finder }) => {
    const now = record.now()
    const today = startOf(dateOf(now))
    const work = finder.agentWork(Math.max(now - DAY_MS, record.cutoff() ?? 0), now)
    if (work === null) return null
    const states = sessionStates(work, now)
    // A script's or another agent's session isn't one the person runs; a subagent's work shows in its session's status.
    return work
      .filter((s) => s.origin === 'interactive' && (states.get(s)!.status !== 'finished' || states.get(s)!.last_activity_wall_ms >= today))
      .map((s): AgentSessionRow => {
        const st = states.get(s)!
        return {
          agent: agentName(s.agent),
          session_id: s.session_id,
          project: s.project_dir?.split(/[\\/]/).filter(Boolean).at(-1) ?? null,
          dir: s.project_dir,
          branch: s.branch,
          client: clientName(s),
          status: st.status,
          stopped_ms: st.stopped_wall_ms,
          until_ms: st.until_wall_ms,
          last_ms: st.last_activity_wall_ms,
          note: pickupNote(s, st, now),
        }
      })
      .sort((a, b) => b.last_ms - a.last_ms)
  },
}
