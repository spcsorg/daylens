import { useEffect, useState } from 'react'
import type { AgentStatus } from '../../../../shared/agents.ts'
import { useQuery } from '../../lib/api.ts'

const WAITING = new Set<AgentStatus>(['usage_limit', 'stalled', 'waiting_on_you'])

/** How many of today's agent sessions have stopped until the person does something. */
export function useChatBadge(): number {
  // Time alone can stop a session, so it is read again when the next one changes.
  const [at, setAt] = useState<number>()
  const { data } = useQuery({ q: 'agents' }, { live: true, at })
  useEffect(() => setAt(data?.length ? Math.min(...data.map((s) => s.changes_ms)) : undefined), [data])
  return data?.filter((s) => WAITING.has(s.status)).length ?? 0
}
