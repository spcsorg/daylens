import { Component, createRef, type ReactNode } from 'react'
import type { Scope } from './Today.tsx'

type Card = { rect: DOMRect; date: string; element: HTMLElement; parts: Map<string, DOMRect> }
type Scene = { cards: Map<string, Card>; pockets: Map<string, DOMRect>; grid?: { element: HTMLElement; rect: DOMRect; opacity: number } }
type Props = { scope: Scope; children: ReactNode }
const curve = 'cubic-bezier(.23,.76,.18,1)'
const fold = 'cubic-bezier(.32,.04,.2,1)'
const weekTitle = '.week-session-title'
const weekTime = '.week-session-ms'
const dayTitle = '.session-title'
const dayTime = '.session-when'
const icon = '.app-icon'

function scene(root: HTMLElement, dayWeek: boolean): Scene {
  const cards = new Map<string, Card>()
  const pockets = new Map<string, DOMRect>()
  const grid = root.querySelector<HTMLElement>('.month-page .month-frame')
  if (grid) {
    for (const el of grid.querySelectorAll<HTMLElement>('.day-folder')) pockets.set(el.dataset.date!, el.getBoundingClientRect())
    return { cards, pockets, grid: { element: grid, rect: grid.getBoundingClientRect(), opacity: Number(getComputedStyle(grid).opacity) } }
  }
  for (const el of root.querySelectorAll<HTMLElement>('.week-session, .session')) {
    const rect = el.getBoundingClientRect()
    const parts = new Map<string, DOMRect>()
    if (dayWeek) {
      for (const selector of [icon, dayTitle, dayTime, weekTitle, weekTime]) {
        const box = el.querySelector(selector)?.getBoundingClientRect()
        if (box) parts.set(selector, new DOMRect(box.x - rect.x, box.y - rect.y, box.width, box.height))
      }
    }
    cards.set(el.dataset.hour!, { rect, date: el.dataset.date!, element: el, parts })
  }
  return { cards, pockets }
}

function slots(folders: Map<string, DOMRect>, cards: Map<string, Card>) {
  const days = new Map<string, Card[]>()
  const positions = new Map<Card, DOMRect>()
  for (const card of cards.values()) {
    if (!folders.has(card.date)) continue
    const day = days.get(card.date) ?? []
    day.push(card)
    days.set(card.date, day)
  }
  for (const [date, day] of days) {
    const box = folders.get(date)!
    const step = box.height * .6 / day.length
    day.forEach((card, i) => {
      const scale = Math.min(1, box.width * .84 / card.rect.width, Math.max(1, step - 1) / card.rect.height)
      const w = card.rect.width * scale
      const h = card.rect.height * scale
      positions.set(card, new DOMRect(box.left + (box.width - w) / 2, box.top + box.height * .16 + (i + .5) * step - h / 2, w, h))
    })
  }
  return positions
}

function face(card: Card) {
  const copy = card.element.cloneNode(true) as HTMLElement
  copy.className = card.element.matches('.session') ? 'flight-day' : 'flight-week'
  copy.removeAttribute('data-hour')
  copy.removeAttribute('style')
  copy.style.width = `${card.rect.width}px`
  copy.style.height = `${card.rect.height}px`
  for (const img of copy.querySelectorAll<HTMLImageElement>('img.app-icon')) {
    const tile = document.createElement('span')
    tile.className = 'app-icon'
    tile.style.width = `${img.width}px`
    tile.style.height = `${img.height}px`
    tile.style.fontSize = `${Math.round(img.width * .56)}px`
    img.replaceWith(tile)
    img.className = ''
    tile.append(img)
    img.onerror = () => {
      tile.classList.add('blank')
      tile.textContent = img.dataset.monogram ?? ''
    }
  }
  return copy
}

export class CalendarZoom extends Component<Props, {}, Scene | null> {
  root = createRef<HTMLDivElement>()
  layer = createRef<HTMLDivElement>()
  animations: Animation[] = []
  flying = new Map<string, () => { rect: DOMRect; opacity: number }>()

  getSnapshotBeforeUpdate(prev: Props) {
    if (prev.scope === this.props.scope) return null
    return scene(this.root.current!, prev.scope !== 'month' && this.props.scope !== 'month')
  }

  clear() {
    for (const animation of this.animations) animation.cancel()
    this.animations = []
    this.flying.clear()
    this.layer.current?.replaceChildren()
  }

  componentWillUnmount() { this.clear() }

  morph(el: HTMLElement, week: Card, day: Card, toDay: boolean, duration: number) {
    const small = face(week)
    const large = face(day)
    el.append(large, small)
    const play = (target: Element, frames: Keyframe[]) => {
      this.animations.push(target.animate(frames, { duration, easing: curve, fill: 'both' }))
    }
    const fade = (target: Element, show: boolean, start = .38, end = 1) => {
      const frames = [{ opacity: 0 }, { opacity: 0, offset: start }, { opacity: 1, offset: end }, { opacity: 1 }]
      play(target, show === toDay ? frames : frames.reverse().map(f => f.offset === undefined ? f : { ...f, offset: 1 - f.offset }))
    }
    const handoff = toDay ? .32 : .68
    const place = (week: DOMRect, day: DOMRect, origin: DOMRect, ratio: number, text = true) => {
      const at = (x: number, y: number, s: number) => `translate(${x - origin.x}px, ${y - origin.y}px) scale(${s})`
      const scale = origin === day ? 1 / ratio : 1
      const frames = [
        { transform: at(week.x, week.y, scale) },
        { transform: at(text ? week.x + .64 * (day.x - week.x) : week.x, week.y, scale), offset: handoff },
        { transform: at(day.x, day.y, scale * ratio) },
      ]
      return toDay ? frames : frames.reverse()
    }
    const primary = large.querySelector(icon)
    const start = week.parts.get(icon)
    const end = day.parts.get(icon)
    if (primary && start && end) {
      small.querySelector<HTMLElement>(icon)!.style.visibility = 'hidden'
      play(primary, place(start, end, end, end.width / start.width, false))
    } else if (primary) fade(primary, true, .66)
    for (const [w, d] of [[weekTitle, dayTitle], [weekTime, dayTime]] as const) {
      const a = week.parts.get(w)
      const b = day.parts.get(d)
      const full = large.querySelector(d)!
      if (!a || !b) {
        fade(full, true)
        continue
      }
      const compact = small.querySelector(w)!
      const scale = w === weekTitle ? 15 / 13 : 13 / 11.5
      for (const [part, frames] of [
        [compact, place(a, b, a, scale)],
        [full, place(a, b, b, scale)],
      ] as const) {
        play(part, frames)
        const enters = (part === full) === toDay
        play(part, [{ opacity: enters ? 0 : 1 }, { opacity: enters ? 0 : 1, offset: handoff }, { opacity: enters ? 1 : 0, offset: handoff }, { opacity: enters ? 1 : 0 }])
      }
    }
    for (const item of large.querySelectorAll('.session-project, .session-places')) {
      const dx = week.rect.width - day.rect.width
      const frames = [{ transform: `translateX(${dx}px)` }, { transform: 'none' }]
      play(item, toDay ? frames : frames.reverse())
      fade(item, true, .65)
    }
    for (const item of large.querySelectorAll('.session-summary, .session-now')) fade(item, true, .55)
    for (const item of small.querySelectorAll('.week-meta')) fade(item, false, .66)
    const edge = document.createElement('div')
    edge.className = 'flight-edge'
    el.append(edge)
    fade(edge, false)
  }

  componentDidUpdate(prev: Props, _: unknown, before: Scene | null) {
    if (!before) return
    const interrupted = new Map([...this.flying].map(([key, read]) => [key, read()]))
    this.clear()
    const root = this.root.current!
    const layer = this.layer.current!
    const month = this.props.scope === 'month'
    const duration = month || prev.scope === 'month' ? 480 : 310
    const fade = (el: Element, ms: number) => this.animations.push(el.animate({ opacity: [0, 1] }, { duration: ms, easing: 'ease-out' }))
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      fade(root, 120)
      return
    }
    const dayWeek = !month && prev.scope !== 'month'
    const after = scene(root, dayWeek)
    const bounds = root.getBoundingClientRect()
    const visible = (r: DOMRect) => r.bottom >= bounds.top && r.top < bounds.bottom
    const ids = new Set([...before.cards.keys(), ...after.cards.keys()])
    const pockets = slots(month ? after.pockets : before.pockets, month ? before.cards : after.cards)
    const matches: HTMLElement[] = []
    for (const id of ids) {
      const a = before.cards.get(id)
      const b = after.cards.get(id)
      const card = b ?? a!
      const folded = pockets.get(card)
      const previous = interrupted.get(id)
      const from = previous?.rect ?? a?.rect ?? folded ?? card.rect
      const to = b?.rect ?? folded ?? card.rect
      if (!visible(from) && !visible(to)) continue
      const el = document.createElement('div')
      Object.assign(el.dataset, { flight: id, date: card.date, project: card.element.dataset.project })
      const width = folded ? card.rect.width : Math.max(from.width, to.width)
      const height = folded ? card.rect.height : Math.max(from.height, to.height)
      el.style.width = `${width}px`
      el.style.height = `${height}px`
      const options = { duration, easing: folded ? fold : curve, fill: 'both' as const }
      if (a && b) {
        const toDay = this.props.scope === 'day'
        this.morph(el, toDay ? a : b, toDay ? b : a, toDay, duration)
        matches.push(el)
      } else {
        el.append(face(card))
        layer.append(el)
      }
      const transform = (r: DOMRect) => `translate3d(${r.left - bounds.left}px,${r.top - bounds.top}px,0) scale(${folded ? r.width / card.rect.width : 1})`
      const start = previous?.opacity ?? (b ? 0 : 1)
      const frames: Keyframe[] = folded ? [
        { transform: transform(from), opacity: start },
        { opacity: start, offset: b && start === 0 ? .52 : .12 },
        { opacity: b ? 1 : 0, offset: b ? .88 : .48 },
        { transform: transform(to), opacity: b ? 1 : 0 },
      ] : [{ transform: transform(from) }, { transform: transform(to) }]
      const move = el.animate(frames, options)
      this.animations.push(move)
      this.flying.set(id, () => {
        const p = move.effect?.getComputedTiming().progress ?? 1
        const mix = (x: number, y: number) => x + (y - x) * p
        const rect = new DOMRect(mix(from.x, to.x), mix(from.y, to.y), mix(from.width, to.width), mix(from.height, to.height))
        return { rect, opacity: Number(getComputedStyle(el).opacity) }
      })
      if (a && b) {
        const clip = (r: DOMRect) => `inset(0 ${width - r.width}px ${height - r.height}px 0 round 9px)`
        this.animations.push(el.animate({ clipPath: [clip(from), clip(to)] }, options))
      } else if (!folded) {
        this.animations.push(el.animate({ opacity: b ? [start, 1, 1] : [start, 0, 0], offset: [0, b ? .55 : .3, 1] }, { duration, fill: 'both' }))
      }
      if (b) this.animations.push(b.element.animate({ opacity: [0, 0] }, options))
    }
    layer.append(...matches)
    for (const el of root.querySelectorAll('.header, .week-day-head, .ribbon, .session-day > header, .time-by-app')) fade(el, month ? 330 : 210)
    if (after.grid) this.animations.push(after.grid.element.animate({ opacity: [0, 1] }, { delay: 112, duration: 218, easing: 'ease-out', fill: 'backwards' }))
    if (before.grid) {
      const { element, rect, opacity } = before.grid
      const grid = element.cloneNode(true) as HTMLElement
      grid.querySelector<HTMLElement>('.month-head')!.style.visibility = 'hidden'
      Object.assign(grid.style, { position: 'absolute', top: `${rect.y - bounds.y}px`, left: `${rect.x - bounds.x}px`, width: `${rect.width}px` })
      layer.prepend(grid)
      this.animations.push(grid.animate({ opacity: [opacity, 0] }, { duration: 145, fill: 'both' }))
    }
    const last = this.animations.find(animation => animation.effect?.getTiming().duration === duration)
    const finish = last ?? this.animations.at(-1)
    if (finish) finish.onfinish = () => { if (this.animations.includes(finish)) this.clear() }
  }

  render() {
    return <div className="calendar-zoom" ref={this.root}>
      {this.props.children}
      <div className="calendar-flights" ref={this.layer} aria-hidden="true" inert />
    </div>
  }
}
