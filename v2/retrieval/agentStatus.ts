// Where each agent session stands and how another agent picks it up, read from session metadata alone.
import type { AgentSessionWork } from './reader.ts'

export type AgentStatus = 'working' | 'waiting_on_you' | 'usage_limit' | 'stalled' | 'finished'

// An open turn with nothing recorded for this long has stalled. A running command records nothing until it ends, so
// this is twice the longest command Claude Code runs by default (10 minutes). A session counts its subagents' activity.
export const STALLED_AFTER_MS = 20 * 60_000

export interface SessionState {
  status: AgentStatus
  // What stopped it, for the note.
  why: 'limit' | 'question' | 'interrupted' | 'quiet' | 'failed' | 'completed' | null
  // When it stopped; null while working.
  stopped_wall_ms: number | null
  // When a usage limit resets, if the log says.
  until_wall_ms: number | null
  // Its latest activity, or its subagents' if later.
  last_activity_wall_ms: number
  // The session that resumes it: a subagent goes on through the session that started it.
  resume_session: string
}

const key = (agent: string, session: string) => `${agent}\u0000${session}`
const lastOf = (s: AgentSessionWork) => Math.max(...s.turns.map((t) => t.end_wall_ms))

/** Each session's state at `now` from the turns and waits read, so as of the end of a span that ends earlier. Every session has at least one turn. */
export function sessionStates(sessions: readonly AgentSessionWork[], now: number): Map<AgentSessionWork, SessionState> {
  const children = new Map<string, AgentSessionWork[]>()
  for (const s of sessions) if (s.parent_session_id !== null) children.set(key(s.agent, s.parent_session_id), [...(children.get(key(s.agent, s.parent_session_id)) ?? []), s])
  const active = (s: AgentSessionWork, seen = new Set<AgentSessionWork>()): number => {
    seen.add(s)
    return Math.max(lastOf(s), ...(children.get(key(s.agent, s.session_id)) ?? []).filter((c) => !seen.has(c)).map((c) => active(c, seen)))
  }
  const byKey = new Map(sessions.map((s) => [key(s.agent, s.session_id), s]))
  const root = (s: AgentSessionWork): string => {
    const seen = new Set([s])
    for (let r = s; ; ) {
      if (r.parent_session_id === null) return r.session_id
      const up = byKey.get(key(r.agent, r.parent_session_id))
      if (!up || seen.has(up)) return r.parent_session_id
      seen.add((r = up))
    }
  }
  const out = new Map<AgentSessionWork, SessionState>()
  for (const s of sessions) {
    const last = s.turns.at(-1)!
    const busy = active(s)
    const resume = root(s)
    const state = (status: AgentStatus, why: SessionState['why'], at: number | null, until: number | null = null) => ({ status, why, stopped_wall_ms: at, until_wall_ms: until, last_activity_wall_ms: busy, resume_session: resume })
    const limit = s.waits.findLast((w) => w.reason === 'usage_limit' && w.end_wall_ms === null)
    const question = s.waits.find((w) => w.reason === 'question' && w.end_wall_ms === null && w.start_wall_ms >= last.start_wall_ms)
    if (limit) out.set(s, state('usage_limit', 'limit', limit.start_wall_ms, limit.until_wall_ms))
    else if (last.end_state === null || last.end_state === 'missing') {
      if (question) out.set(s, state('waiting_on_you', 'question', question.start_wall_ms))
      else if (now - busy < STALLED_AFTER_MS) out.set(s, state('working', null, null))
      else out.set(s, state('stalled', 'quiet', busy))
    } else if (last.end_state === 'aborted') out.set(s, state('waiting_on_you', 'interrupted', last.end_wall_ms))
    else if (last.end_state === 'failed') out.set(s, state('stalled', 'failed', last.end_wall_ms))
    else out.set(s, state('finished', 'completed', last.end_wall_ms))
  }
  return out
}

const AGENT_NAMES: Record<string, string> = { claude_code: 'Claude Code', codex: 'Codex' }

// The client names these agents write, as seen in their logs.
const CLIENT_NAMES: Record<string, Record<string, string>> = {
  claude_code: { cli: 'a terminal', 'claude-desktop': 'the Claude app', 'sdk-cli': 'claude -p', 'sdk-ts': 'the Agent SDK', 't3-code': 'T3 Code' },
  codex: { 'codex-tui': 'a terminal', 'Codex Desktop': 'the Codex app', codex_exec: 'codex exec' },
}

export const agentName = (agent: string) => AGENT_NAMES[agent] ?? agent

/** The client the session started in, named as a person would. */
export const clientName = (s: AgentSessionWork) => (s.client === null ? null : (CLIENT_NAMES[s.agent]?.[s.client] ?? s.client))

/** The command that resumes the session; run it in the session's project folder. */
export function resumeCommand(s: AgentSessionWork, st: SessionState): string {
  return s.agent === 'codex' ? `codex resume ${st.resume_session}` : `claude --resume ${st.resume_session}`
}

function localTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** A note another agent can resume the session from: where it is, where it stopped and the command that resumes it. */
export function pickupNote(s: AgentSessionWork, st: SessionState, now: number): string {
  const client = clientName(s)
  const who = st.resume_session === s.session_id ? `session ${s.session_id}` : `subagent ${s.session_id} of session ${st.resume_session}`
  const head = [`${agentName(s.agent)} ${who}`, s.project_dir && `in ${s.project_dir}`, s.branch && `on branch ${s.branch}`, client && `started in ${client}`].filter(Boolean)
  const at = st.stopped_wall_ms === null ? '' : localTime(st.stopped_wall_ms)
  const until = st.until_wall_ms === null ? '' : ` The limit ${st.until_wall_ms > now ? 'resets' : 'reset'} at ${localTime(st.until_wall_ms)}.`
  const where = {
    limit: `It stopped at a usage limit at ${at}.${until}`,
    question: `It asked a question at ${at} and is waiting for an answer.`,
    interrupted: `It was stopped at ${at} and is waiting for its next instruction.`,
    quiet: `Its turn has had no activity since ${at}.`,
    failed: `Its turn failed at ${at}.`,
    completed: `It finished its turn at ${at}.`,
  }
  return [
    `${[head[0], head.slice(1).join(', ')].filter(Boolean).join(' ')}.`,
    st.why === null ? `It is working. Its last activity was at ${localTime(st.last_activity_wall_ms)}.` : where[st.why],
    s.project_dir ? `To pick it up, run this in ${s.project_dir}:` : 'To pick it up, run:',
    resumeCommand(s, st),
  ].join('\n')
}
