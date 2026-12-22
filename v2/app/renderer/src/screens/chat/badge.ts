import { useEffect, useState } from 'react'
import { useQuery } from '../../lib/api.ts'
import { needsYou } from './words.ts'

/** How many agent sessions need the person, for the number on Chat. */
export function useChatBadge(): number {
  // Time alone moves a session on, so it reads again when the next one changes.
  const [at, setAt] = useState<number>()
  const { data } = useQuery({ q: 'agents' }, { live: true, at })
  useEffect(() => setAt(data?.length ? Math.min(...data.map((s) => s.changes_ms)) : undefined), [data])
  return data?.filter((s) => needsYou(s.status)).length ?? 0
}
