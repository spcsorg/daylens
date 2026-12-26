import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Interval, SessionView } from '../../../../shared/sessions.ts'
import { act, keep, query } from '../../lib/api.ts'
import { addDays, clock, shortDay } from '../../lib/format.ts'
import { useToast } from '../../ui/overlays.tsx'
import { adjust, dayOf, HOUR_PX, identity, type Edge } from './calendarTime.ts'

export const CalendarContext = createContext<{
  save: (s: SessionView, next: Interval) => void
  selected: string | null
  select: (key: string | null) => void
} | null>(null)

type Draft = { time: Interval; x: number; y: number; height: number; width: number; merge?: SessionView; invalid?: boolean }
const project = (s: SessionView) => s.work[0]?.key.startsWith('p:') ? s.work[0] : null

/** The sessions a dragged one can find under the pointer: the same list until one of them starts, goes or is renamed, so an update to one doesn't draw them all. */
export function useTargets(sessions: SessionView[]): SessionView[] {
  return useMemo(() => sessions, [sessions.map((s) => `${identity(s)} ${s.work[0]?.key} ${s.work[0]?.name}`).join()])
}

export function useSessionGesture(s: SessionView, all: SessionView[]) {
  const { save, selected } = useContext(CalendarContext)!
  const toast = useToast()
  const [draft, setDraft] = useState<Draft | null>(null)
  const drag = useRef<(() => void) | null>(null)
  const skipClick = useRef(false)
  const editable = !s.current && s.ms !== null
  const start = dayOf(s.start_ms)
  const merge = async (other: SessionView) => {
    const detail = (row: SessionView) => {
      const { start_ms, end_ms } = row.recorded ?? row
      return query({ q: 'session', start_ms, end_ms }).then(d => d.groups.find(g => g.key === project(row)?.key)?.project)
    }
    const [from, into] = await Promise.all([detail(s), detail(other)])
    if (!from || !into || from.folders.some(f => into.folders.includes(f))) throw new Error()
    const change = async (target: string[] | null) => {
      const result = await act({ a: 'merge_project', from: from.folders, into: target })
      if (!result.ok) throw new Error()
    }
    await change(into.folders)
    toast({ text: `${project(s)!.name} is now part of ${project(other)!.name}`, action: { label: 'Undo', run: () => void change(null).catch(() => toast({ text: 'Couldn’t separate these projects. Try again.', error: true })) } })
  }

  useLayoutEffect(() => () => drag.current?.(), [])
  useLayoutEffect(() => {
    if (!draft) return
    const cancel = () => { drag.current?.(); setDraft(null) }
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      cancel()
    }
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', cancel)
    }
  }, [!!draft])

  const preview = (next: Interval | null, rect: DOMRect, column?: DOMRect): Draft => {
    const time = next ?? s
    const minute = (d: Date) => d.getHours() * 60 + d.getMinutes()
    const dy = (minute(new Date(time.start_ms)) - minute(new Date(s.start_ms))) * HOUR_PX / 60
    const delta = (time.end_ms - time.start_ms - (s.end_ms - s.start_ms)) / 3_600_000 * HOUR_PX
    return { time, invalid: !next, x: column ? column.left + 4 : rect.left, width: column ? column.width - 7 : rect.width, y: rect.top + dy, height: Math.max(8, rect.height + delta) }
  }

  const down = (e: PointerEvent<HTMLButtonElement>) => {
    skipClick.current = false
    // A finger scrolls.
    if (!editable || e.pointerType !== 'mouse' || e.button !== 0) return
    setDraft(null)
    const el = e.currentTarget
    const rect = el.getBoundingClientRect()
    const slipped = e.clientX < rect.left || e.clientX >= rect.right
    const edge = ((e.target as HTMLElement).dataset.edge ?? 'move') as Edge
    const columns = [...document.querySelectorAll<HTMLElement>('.week-day')]
    const calendar = el.closest('.calendar-view')!.getBoundingClientRect()
    const scroller = el.closest('.scroll')!
    const { scrollTop: top, scrollLeft: left } = scroller
    const id = e.pointerId
    let last = e.nativeEvent
    let frame = 0
    let boxes: { date: string; box: DOMRect }[] | undefined
    let next: Draft | undefined
    let timer: number | undefined
    let target: SessionView | undefined
    let anchor = { x: 0, y: 0 }
    let armed = false
    el.setPointerCapture(id)
    const show = (d: Draft) => setDraft((was) => keep(was, d))
    const follow = () => {
      frame = 0
      const p = last
      if (!next && Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) < 4) return
      const scrolled = scroller.scrollTop - top
      const dy = p.clientY - e.clientY + scrolled
      skipClick.current = true
      const vertical = slipped && scroller.scrollLeft === left && Math.abs(p.clientX - e.clientX) < 4
      const x = vertical ? Math.max(rect.left + 1, Math.min(rect.right - 1, e.clientX)) : p.clientX
      boxes ??= columns.map(c => ({ date: c.dataset.date!, box: c.getBoundingClientRect() }))
      const column = boxes.find(c => x >= c.box.left && x < c.box.right)
      const date = edge === 'move' && column ? column.date : start
      const time = adjust(s, edge, Math.round(dy * 12 / HOUR_PX), date, Date.now())
      next = preview(time, new DOMRect(rect.x - scroller.scrollLeft + left, rect.y - scrolled, rect.width, rect.height), edge === 'move' ? column?.box : undefined)
      // An edge already stops at midnight and now, so only a move can leave the calendar.
      if (edge === 'move' && (x < calendar.left || x > calendar.right || p.clientY < calendar.top || p.clientY > calendar.bottom ||
        columns.length && (!column || p.clientY < column.box.top || p.clientY > column.box.bottom))) next.invalid = true
      const hit = edge === 'move' && project(s) && document.elementFromPoint(x, p.clientY)?.closest<HTMLElement>('[data-hour]')
      const over = hit ? all.find(a => identity(a) === Number(hit.dataset.hour) && project(a) && project(a)?.key !== project(s)?.key) : undefined
      if (target !== over || Math.hypot(p.clientX - anchor.x, p.clientY - anchor.y) > 6) {
        clearTimeout(timer)
        target = over
        anchor = { x: p.clientX, y: p.clientY }
        armed = false
        if (over) timer = window.setTimeout(() => {
          if (!next) return
          armed = true
          next = { ...next, merge: over }
          show(next)
        }, 750)
      } else if (over && armed) next.merge = over
      show(next)
    }
    const soon = () => { frame ||= requestAnimationFrame(follow) }
    const move = (p: globalThis.PointerEvent) => {
      if (p.pointerId !== id) return
      last = p
      // The first is drawn at once, since Escape cancels only a drag that has been drawn.
      if (next) soon()
      else follow()
    }
    const scroll = () => {
      boxes = undefined
      if (next) soon()
    }
    const clear = () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', scroll)
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('lostpointercapture', cancel)
      if (el.hasPointerCapture(id)) el.releasePointerCapture(id)
      drag.current = null
    }
    const cancel = () => { clear(); setDraft(null) }
    const up = (p: globalThis.PointerEvent) => {
      if (p.pointerId !== id) return
      // Where it was let go counts, though no frame has drawn it yet.
      if (frame) {
        cancelAnimationFrame(frame)
        follow()
      }
      cancel()
      if (!next || next.invalid) return
      if (next.merge) void merge(next.merge).catch(() => toast({ text: 'Couldn’t join these projects. Try again.', error: true }))
      else save(s, next.time)
    }
    drag.current = clear
    scroller.addEventListener('scroll', scroll)
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('lostpointercapture', cancel)
  }

  const key = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!editable || drag.current || e.metaKey || e.ctrlKey) return
    if (e.key === 'Enter' && draft) {
      e.preventDefault()
      save(s, draft.time)
      setDraft(null)
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    const prev = draft?.time ?? s
    const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight'
    const delta = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1
    const edge = horizontal ? 'move' : e.altKey ? 'start' : e.shiftKey ? 'end' : 'move'
    const date = addDays(dayOf(prev.start_ms), horizontal ? delta : 0)
    const time = adjust(prev, edge, horizontal ? 0 : delta, date, Date.now())
    if (!time) return
    const rect = e.currentTarget.getBoundingClientRect()
    const column = document.querySelector(`.week-day[data-date="${date}"]`)?.getBoundingClientRect()
    setDraft(preview(time, rect, column))
  }

  return {
    props: {
      'data-hour': identity(s), 'data-date': start, 'data-adjusted': !!s.recorded || undefined,
      'data-dim': selected && !s.work.some(w => w.key === selected) || undefined,
      'data-dragging': !!draft || undefined,
      'aria-description': editable ? 'Arrows move. Option or Alt with up or down adjusts the start, Shift adjusts the end. Enter saves, Escape cancels.' : undefined,
      onPointerDown: down, onKeyDown: key, onBlur: () => { if (!drag.current) setDraft(null) },
      onClickCapture: (e: React.MouseEvent) => {
        if (skipClick.current && e.detail) e.stopPropagation()
        skipClick.current = false
      },
    },
    handles: editable && <><span data-edge="start" /><span data-edge="end" /></>,
    preview: draft && createPortal(
      <div className="session-drag" data-project={s.work[0]?.color ?? 0} style={{ transform: `translate3d(${draft.x}px,${draft.y}px,0)` }}>
        <div className="drag-fill" style={{ transform: `scale(${draft.width / 120},${draft.height / 80})` }} />
        <span role="status" style={{ top: draft.y < 85 ? draft.height + 6 : -34, left: Math.min(0, window.innerWidth - draft.x - 240) }}>
          {draft.invalid ? 'Outside the calendar' : draft.merge ? `Merge into ${project(draft.merge)!.name}` : `${shortDay(dayOf(draft.time.start_ms))} · ${clock(draft.time.start_ms)} – ${clock(draft.time.end_ms)}`}
        </span>
        {draft.height > 26 && <strong style={{ width: draft.width - 20 }}>{s.title}</strong>}
      </div>, document.body),
  }
}
