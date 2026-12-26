import { useEffect, useState } from 'react'
import type { AgentSessionRow } from '../../../../shared/agents.ts'
import { useQuery } from '../../lib/api.ts'
import { needsYou } from './words.ts'

const ORDER: AgentSessionRow['status'][] = ['usage_limit', 'waiting_on_you', 'stalled', 'working', 'finished']

/** The person's agent sessions, those that need them first, then the most recent. */
export function useSessions() {
  // Time alone moves a session on (a working turn goes quiet, a limit resets), so it reads again when the next row changes.
  const [at, setAt] = useState<number>()
  const q = useQuery({ q: 'agents' }, { live: true, at })
  useEffect(() => setAt(q.data?.length ? Math.min(...q.data.map((s) => s.changes_ms)) : undefined), [q.data])
  return { ...q, at, data: q.data && [...q.data].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.last_ms - a.last_ms) }
}

export type Sessions = ReturnType<typeof useSessions>

/** How many of them need the person, for the number on Chat. */
export const waitingIn = ({ data }: Pick<Sessions, 'data'>): number => data?.filter((s) => needsYou(s.status)).length ?? 0
export const useChatBadge = (): number => waitingIn(useSessions())
