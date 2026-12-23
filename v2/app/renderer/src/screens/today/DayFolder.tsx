// A recorded day in the month, drawn as a folder in the colour of what it mostly went to, holding its longest pieces of work. The pointer resting on it, a click or
// keyboard focus fans the cards out; a card under the pointer lifts and opens its session; Escape folds them. A pointer only passing over
// moves nothing, and every move is a transform, so sweeping across the month costs no layout and no repaint.
import { useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type PointerEvent } from 'react'
import type { DayPiece } from '../../../../shared/today.ts'
import { clock, duration, longDay } from '../../lib/format.ts'
import { Fade } from '../../ui/Fade.tsx'
import { FAN, LIFT, PEEK, PRESS, halt, move, type Posed } from '../../ui/spring.ts'
import { cardPose, DWELL_MS, INTENT_MS, LINGER_MS, type FolderState } from './folderPose.ts'

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const u = (n: number) => `calc(${n} * var(--u))`
// How many of the longest cards fit open in a folder this wide, with the date still on its front.
const fits = (width: number) => (width >= 108 ? 3 : width >= 81 ? 2 : 1)
// The face's outline: a lip along the top, higher at the right.
const FACE = 'M0 .2136Q0 .1019 .0627 .1019H.4169C.4959 .1019 .4823 0 .5668 0H.9373Q1 0 1 .1117V.8835Q1 1 .9373 1H.0627Q0 1 0 .8835Z'

/** The folder's two shapes, in fractions of the box they clip, drawn once per month. */
export function FolderShapes() {
  return (
    <svg width="0" height="0" aria-hidden="true" className="df-shapes">
      <clipPath id="df-back" clipPathUnits="objectBoundingBox">
        <path d="M0 .0748Q0 0 .0627 0H.3351C.406 0 .3924 .085 .4768 .085H.9401Q1 .085 1 .1633V.9252Q1 1 .9401 1H.0599Q0 1 0 .9252Z" />
      </clipPath>
      <clipPath id="df-face" clipPathUnits="objectBoundingBox">
        <path d={FACE} />
      </clipPath>
      <linearGradient id="df-edge" x2="0" y2="1">
        <stop stopColor="white" stopOpacity=".88" />
        <stop offset=".42" stopColor="white" stopOpacity=".24" />
        <stop offset="1" stopColor="white" stopOpacity=".38" />
      </linearGradient>
    </svg>
  )
}

export function DayFolder({ date, isToday, total, color, pieces, onDay, onSession }: { date: string; isToday: boolean; total: number; color: number; pieces: DayPiece[]; onDay: () => void; onSession: (start: number) => void }) {
  const [s, setS] = useState<FolderState>({ active: false, open: false, raised: null })
  const ease = useRef(FAN)
  const root = useRef<HTMLDivElement>(null)
  const base = useRef<HTMLButtonElement>(null)
  const back = useRef<HTMLDivElement>(null)
  const shadow = useRef<HTMLDivElement>(null)
  const face = useRef<HTMLDivElement>(null)
  const cards = useRef(new Map<string, HTMLButtonElement>())
  const poses = useRef(new Map<string, Posed>())
  const shell = useRef({ back: {} as Posed, face: {} as Posed })
  const tilt = useRef(0)
  const shown = useRef(3)
  const timer = useRef<number | undefined>(undefined)
  const now = useRef(s)
  now.current = s
  // Longest in front.
  const stack = [...pieces].reverse()

  const set = (next: Partial<FolderState>, by: (t: number) => number) => {
    ease.current = by
    // Kept ahead of the render, so a leave and an enter in the same frame each see the other.
    now.current = { ...now.current, ...next }
    setS(now.current)
  }

  const paintShell = (by: (t: number) => number) => {
    const { active, open } = now.current
    const quiet = still()
    move(shell.current.back, [active ? 1 : 0], ([p = 0]) => {
      back.current!.style.transform = `translateY(${u(-6 * p)})`
      shadow.current!.style.transform = `translateY(${u(13 - 2 * p)}) scaleX(${1 + 0.06 * p})`
    }, PEEK, 620, quiet)
    move(shell.current.face, [active ? 1 : 0, open ? 1 : 0, tilt.current], ([a = 0, b = 0, r = 0]) => {
      face.current!.style.transform = `perspective(${u(950)}) translateY(calc(${-6 * a} * var(--u) + ${b} * var(--drop))) rotateZ(${-1.45 * r}deg) rotateY(${-2 * r}deg) rotateX(${-4 * a - 6 * b}deg) scaleY(${1 - 0.006 * a - 0.018 * b})`
    }, by, 620, quiet)
  }

  useLayoutEffect(() => {
    const quiet = still()
    // A card that left the top three starts afresh if it comes back.
    for (const [title, key] of poses.current) {
      if (stack.some((p) => p.title === title)) continue
      halt(key)
      poses.current.delete(title)
    }
    stack.forEach((p, i) => {
      const el = cards.current.get(p.title)
      if (!el) return
      let key = poses.current.get(p.title)
      if (!key) poses.current.set(p.title, (key = {}))
      move(key, cardPose(i, stack.length, s, Math.min(stack.length, shown.current)), ([x = 0, y = 0, n = 0, deg = 0, k = 1]) => {
        el.style.transform = `translate3d(${u(x)}, calc(${y} * var(--u) + ${n} * var(--band)), 0) rotate(${deg}deg) scale(${k})`
      }, ease.current, 620, quiet)
    })
    paintShell(ease.current)
  })

  // Before the refs detach, so no frame paints a folder that is gone.
  useLayoutEffect(() => () => {
    clearTimeout(timer.current)
    for (const key of [...poses.current.values(), shell.current.back, shell.current.face]) halt(key)
  }, [])

  const fold = () => set({ open: false, raised: null }, FAN)
  const fan = () => {
    clearTimeout(timer.current)
    shown.current = fits(root.current!.offsetWidth)
    set({ active: true, open: true, raised: null }, FAN)
  }
  const engage = () => {
    if (!now.current.active) set({ active: true }, PEEK)
    if (!now.current.open) timer.current = window.setTimeout(fan, still() ? 0 : DWELL_MS - INTENT_MS)
  }
  const enter = () => {
    clearTimeout(timer.current)
    // A folder still open from a moment ago comes straight back; a shut one waits for the pointer to settle.
    if (now.current.open) engage()
    else timer.current = window.setTimeout(engage, INTENT_MS)
  }
  const leave = () => {
    clearTimeout(timer.current)
    if (root.current?.querySelector(':focus-visible')) return
    if (!now.current.active && !now.current.open) return
    tilt.current = 0
    set({ active: false, raised: null }, PEEK)
    if (now.current.open) timer.current = window.setTimeout(fold, still() ? 0 : LINGER_MS)
  }
  const raise = (i: number | null) => {
    if (!now.current.open || now.current.raised === i) return
    set({ raised: i }, LIFT)
  }
  // A folder that is shut fans out first; one already open goes to its day.
  const press = () => (now.current.open ? onDay() : fan())

  const onPointerMove = (e: PointerEvent) => {
    if (!now.current.active || still() || e.pointerType === 'touch') return
    const rect = e.currentTarget.getBoundingClientRect()
    const r = Math.max(-1, Math.min(1, (2 * (e.clientX - rect.left)) / rect.width - 1))
    if (Math.abs(r - tilt.current) > 0.02) {
      tilt.current = r
      paintShell(PRESS)
    }
  }
  const onFocus = (e: FocusEvent) => {
    if (!e.target.matches(':focus-visible')) return
    clearTimeout(timer.current)
    if (!now.current.open) fan()
  }
  const onBlur = (e: FocusEvent) => {
    if (!root.current?.contains(e.relatedTarget as Node | null) && !root.current?.matches(':hover')) queueMicrotask(leave)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !now.current.open) return
    e.stopPropagation()
    clearTimeout(timer.current)
    base.current?.focus()
    fold()
  }

  const lifted = s.active || s.open
  // Open, the cards that don't fit hide behind the ones shown.
  const hidden = stack.length - Math.min(stack.length, shown.current)
  return (
    <div
      ref={root}
      className={`day-folder${isToday ? ' today' : ''}`}
      data-project={color}
      data-open={s.open || undefined}
      data-lifted={lifted || undefined}
      style={{ '--shown': Math.min(stack.length, shown.current) } as CSSProperties}
      onPointerEnter={(e) => e.pointerType !== 'touch' && enter()}
      onPointerLeave={(e) => e.pointerType !== 'touch' && leave()}
      onPointerMove={onPointerMove}
      onFocus={onFocus}
      onBlur={onBlur}
      onKeyDown={onKeyDown}
    >
      <div className="df-shadow" ref={shadow} />
      <div className="df-back" ref={back} />
      <button ref={base} type="button" className="df-base" aria-label={total > 0 ? `${longDay(date)}, ${duration(total)}` : longDay(date)} aria-expanded={s.open} onClick={press} />
      <div className="df-cards">
        {stack.map((p, i) => (
          <button
            key={p.title}
            ref={(el) => {
              if (el) cards.current.set(p.title, el)
              else cards.current.delete(p.title)
            }}
            type="button"
            className="df-card"
            data-project={p.color}
            style={{ zIndex: i }}
            tabIndex={s.open && i >= hidden ? 0 : -1}
            aria-hidden={!s.open || i < hidden}
            onPointerEnter={() => raise(i)}
            onPointerLeave={() => now.current.raised === i && raise(null)}
            onFocus={(e) => e.target.matches(':focus-visible') && raise(i)}
            onBlur={() => now.current.raised === i && raise(null)}
            onClick={() => onSession(p.start_ms)}
          >
            <Fade className="df-card-title">{p.title}</Fade>
            <span className="df-card-meta">{p.ms > 0 ? `${clock(p.start_ms)} · ${duration(p.ms)}` : clock(p.start_ms)}</span>
          </button>
        ))}
      </div>
      <div className="df-pocket">
        <div className="df-face" ref={face}>
          <div className="df-glass" onClick={press} />
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            <path d={FACE} stroke="url(#df-edge)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" fill="none" />
          </svg>
          <span className="df-label" aria-hidden="true">
            <span className="df-n">{Number(date.slice(8))}</span>
            {total > 0 && <span className="df-t">{duration(total)}</span>}
          </span>
        </div>
      </div>
    </div>
  )
}
