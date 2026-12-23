// The Agents screen's read: today's Claude Code and Codex sessions, where each stands and the note that picks it up.
import type { AgentStatus } from '../../retrieval/agentStatus.ts'
import type { Shipped } from '../../retrieval/commits.ts'

export type { AgentStatus } from '../../retrieval/agentStatus.ts'
export type { SessionCommit, Shipped } from '../../retrieval/commits.ts'

export interface AgentSessionRow {
  agent: string
  session_id: string
  // The project's name (projectName in capture/agents/project.ts), and the session's folder.
  project: string | null
  dir: string | null
  branch: string | null
  // The client it started in, named as a person would.
  client: string | null
  status: AgentStatus
  stopped_ms: number | null
  until_ms: number | null
  last_ms: number
  note: string
  // When the row next changes with nothing new recorded, so the screen reads again then.
  changes_ms: number
}

// What a session committed, and its pickup note with them, keyed by the agent's name and the session id.
export type ShippedRow = Shipped & { note: string }

// shipped runs git, so it is asked for after the rows are on screen.
export type AgentsQuery = { q: 'agents' } | { q: 'shipped' } | { q: 'agent_resume'; agent: string; session_id: string }

// Reopens a session where the person runs that agent, in its own folder.
export type AgentsAction = { a: 'agent_open'; agent: string; session_id: string }

export interface AgentsResults {
  // null: Daylens isn't reading agent sessions on this computer.
  agents: AgentSessionRow[] | null
  shipped: Record<string, ShippedRow> | null
  // The session to resume (a subagent's is the one at its top), where it ran and its pickup note; null once it is gone.
  agent_resume: { session_id: string; dir: string | null; note: string } | null
}
