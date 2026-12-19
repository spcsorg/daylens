// The Agents screen's read: today's Claude Code and Codex sessions, where each stands and the note that picks it up.
import type { AgentStatus } from '../../retrieval/agentStatus.ts'

export type { AgentStatus } from '../../retrieval/agentStatus.ts'

export interface AgentSessionRow {
  agent: string
  session_id: string
  // The project folder's own name, and the folder.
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
}

export type AgentsQuery = { q: 'agents' }

export interface AgentsResults {
  // null: Daylens isn't reading agent sessions on this computer.
  agents: AgentSessionRow[] | null
}
