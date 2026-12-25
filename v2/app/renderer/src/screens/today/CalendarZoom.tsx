import { Component, createRef, type ReactNode } from 'react'
import type { Scope } from './Today.tsx'

type Card = { rect: DOMRect; date: string; project: string; title: string; element: HTMLElement }
type Scene = { cards: Map<string, Card>; pockets: Map<string, DOMRect> }
type Props = { scope: Scope; children: ReactNode }
const curve = 'cubic-bezier(.23,.76,.18,1)'

function scene(root: HTMLElement): Scene {
  const cards = new Map<string, Card>()
  const pockets = new Map<string, DOMRect>()
  for (const el of root.querySelectorAll<HTMLElement>('.day-folder')) pockets.set(el.dataset.date!, el.getBoundingClientRect())
  for (const el of root.querySelectorAll<HTMLElement>('[data-hour], [data-flight]')) {
    const rect = (el.querySelector('.flight-shape') ?? el).getBoundingClientRect()
    const { date, project, hour, flight } = el.dataset
    cards.set(flight ?? hour!, { rect, date: date!, project: project!, title: el.dataset.title ?? '', element: el })
  }
  return { cards, pockets }
}

function pocket(box: DOMRect) {
  return new DOMRect(box.left + box.width * .08, box.top + box.height * .2, box.width * .84, box.height * .54)
}

export class CalendarZoom extends Component<Props, {}, Scene | null> {
  root = createRef<HTMLDivElement>()
  layer = createRef<HTMLDivElement>()
  animations: Animation[] = []

  getSnapshotBeforeUpdate(prev: Props) {
    return prev.scope !== this.props.scope ? scene(this.root.current!) : null
  }

  clear() {
    for (const animation of this.animations) animation.cancel()
    this.animations = []
    this.layer.current?.replaceChildren()
  }

  componentWillUnmount() { this.clear() }

  componentDidUpdate(prev: Props, _: unknown, before: Scene | null) {
    if (!before) return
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
    const after = scene(root)
    const bounds = root.getBoundingClientRect()
    const visible = (r: DOMRect) => r.bottom >= bounds.top && r.top < bounds.bottom
    const ids = new Set([...before.cards.keys(), ...after.cards.keys()])
    for (const id of ids) {
      const a = before.cards.get(id)
      const b = after.cards.get(id)
      const card = b ?? a!
      const src = before.pockets.get(card.date)
      const dst = after.pockets.get(card.date)
      if ((!a && !src && month) || (!b && !dst && prev.scope === 'month')) continue
      const first = a?.rect ?? (src ? pocket(src) : null)
      const last = b?.rect ?? (dst ? pocket(dst) : null)
      if ((!first || !visible(first)) && (!last || !visible(last))) continue
      const focus = this.props.scope === 'day' ? after : before
      const side = card.date < (focus.cards.values().next().value?.date ?? card.date) ? -1 : 1
      const outside = (r: DOMRect) => new DOMRect(r.left + side * Math.min(240, bounds.width * .28), r.top, r.width, r.height)
      const from = first ?? outside(last!)
      const to = last ?? outside(first!)
      const el = document.createElement('div')
      Object.assign(el.dataset, { flight: id, date: card.date, project: card.project, title: card.title })
      const shape = document.createElement('div')
      shape.className = 'flight-shape'
      const width = Math.sqrt(from.width * to.width)
      const height = Math.sqrt(from.height * to.height)
      shape.style.width = `${width}px`
      shape.style.height = `${height}px`
      const title = document.createElement('span')
      title.textContent = card.title
      title.style.width = `${Math.max(0, Math.min(from.width, to.width) - 22)}px`
      el.append(shape, title)
      layer.append(el)
      const translate = (r: DOMRect) => `translate3d(${r.left - bounds.left}px,${r.top - bounds.top}px,0)`
      const scale = (r: DOMRect) => `scale(${r.width / width},${r.height / height})`
      const options = { duration, easing: curve, fill: 'both' as const }
      this.animations.push(
        el.animate({ transform: [translate(from), translate(to)] }, options),
        shape.animate({ transform: [scale(from), scale(to)] }, options),
        el.animate({ opacity: [first ? 1 : 0, last ? 1 : 0, 0], offset: [0, last ? .56 : .44, month ? .88 : 1] }, { duration, fill: 'both' }),
      )
      if (Math.min(from.height, to.height) < 26) title.hidden = true
      else if (month || prev.scope === 'month') this.animations.push(title.animate({ opacity: month ? [1, 0, 0] : [0, 0, 1], offset: [0, .25, .52] }, { duration }))
      if (b && !month) this.animations.push(b.element.animate({ opacity: [0, 0, 1], offset: [0, .45, .91] }, { duration }))
    }
    for (const el of root.querySelectorAll('.month-frame, .header, .week-day-head, .ribbon, .session-day > header, .time-by-app')) fade(el, month ? 330 : 210)
    const last = this.animations.find(animation => animation.effect?.getTiming().duration === duration)
    const finish = last ?? this.animations.at(-1)
    if (finish) finish.onfinish = () => { if (this.animations.includes(finish)) this.clear() }
  }

  render() {
    return <div className="calendar-zoom" ref={this.root}>
      {this.props.children}
      <div className="calendar-flights" ref={this.layer} aria-hidden="true" />
    </div>
  }
}
