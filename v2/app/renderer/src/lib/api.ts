import { useCallback, useEffect, useRef, useState } from 'react'
import type { Action, ActionResult, Query, QueryResult, ReaderEvent, ShellState } from '../../../shared/types.ts'

interface Bridge {
  platform: string
  testOffsetMs: number
  query(q: Query): Promise<unknown>
  onReader(fn: (e: ReaderEvent) => void): () => void
  action(a: Action): Promise<ActionResult>
  rendererError(): void
  shell(): Promise<ShellState>
  onShell(fn: (s: ShellState) => void): () => void
  onNavigate(fn: (to: string) => void): () => void
  onDeletionFailed(fn: () => void): () => void
}

declare global {
  interface Window {
    daylens: Bridge
  }
}

export const bridge = window.daylens

export function query<K extends Query['q']>(q: Extract<Query, { q: K }>): Promise<QueryResult[K]> {
  return bridge.query(q) as Promise<QueryResult[K]>
}

export const act = (a: Action) => bridge.action(a)

const plain = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && Object.getPrototypeOf(x) === Object.prototype

/** `next`, with every part of `prev` that says the same kept as it was, so only what changed is drawn again. */
export function keep<T>(prev: unknown, next: T): T {
  if (Array.isArray(prev) && Array.isArray(next)) {
    const kept = next.map((x, i) => keep(prev[i], x))
    return (kept.length === prev.length && kept.every((x, i) => x === prev[i]) ? prev : kept) as T
  }
  if (plain(prev) && plain(next)) {
    const keys = Object.keys(next)
    const kept = Object.fromEntries(keys.map((k) => [k, keep(prev[k], next[k])]))
    return (keys.length === Object.keys(prev).length && keys.every((k) => k in prev && kept[k] === prev[k]) ? prev : kept) as T
  }
  return next
}

/**
 * A query that refetches when the record changes. `live` also refetches on new activity (screens that show today).
 * Keeps the last result while a new one loads, so switching never flashes empty. `at` also refetches at that time.
 */
export function useQuery<K extends Query['q']>(q: Extract<Query, { q: K }> | null, opts: { live?: boolean; at?: number } = {}): { data: QueryResult[K] | null; error: string | null; refetch: () => void; current: boolean } {
  const [data, setData] = useState<QueryResult[K] | null>(null)
  const [answered, setAnswered] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const key = q ? JSON.stringify(q) : null
  const seq = useRef(0)
  const run = useCallback((fresh = false) => {
    if (!key) return
    const n = ++seq.current
    query(JSON.parse(key) as Extract<Query, { q: K }>).then(
      (r) => {
        if (n !== seq.current) return
        setData((was) => (fresh ? r : keep(was, r)))
        setAnswered(key)
        setError(null)
      },
      (err: Error) => {
        if (n === seq.current) setError(err.message)
      },
    )
  }, [key])
  useEffect(() => run(), [run])
  // Whoever asks again may be waiting on the answer itself, as a timer does, so it comes new even when it says the same.
  const refetch = useCallback(() => run(true), [run])
  // A hidden window does no work: it notes that it is out of date and catches up when shown.
  const stale = useRef(false)
  useEffect(() => {
    const off = bridge.onReader((e) => {
      if (e.e !== 'changed' && !(opts.live && e.e === 'activity')) return
      if (document.hidden) stale.current = true
      else run()
    })
    const onVisible = () => {
      if (document.hidden || !stale.current) return
      stale.current = false
      run()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [run, opts.live])
  useEffect(() => {
    if (opts.at === undefined) return
    const t = setTimeout(
      () => {
        if (document.hidden) stale.current = true
        else run()
      },
      Math.max(0, opts.at - Date.now()),
    )
    return () => clearTimeout(t)
  }, [run, opts.at])
  return { data, error, refetch, current: answered === key }
}

export function useShell(): ShellState | null {
  const [s, setS] = useState<ShellState | null>(null)
  useEffect(() => {
    // A recorder or account update can arrive before the initial snapshot.
    let pending = true
    const off = bridge.onShell(next => {
      pending = false
      setS(next)
    })
    void bridge.shell().then(initial => {
      if (pending) setS(initial)
    })
    return () => {
      pending = false
      off()
    }
  }, [])
  return s
}
