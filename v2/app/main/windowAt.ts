// DAYLENS_WINDOW_AT keeps test runs (e2e, bench) off the screen someone is using. "hidden" never puts the window on
// screen, while the page keeps drawing and its timers keep time. "x,y" opens it at that point without taking the
// keyboard, and stops Daylens if it can't open there. Unset, the window opens where it always does.
import type { BrowserWindow } from 'electron'

export type WindowAt = { x: number; y: number } | 'hidden' | undefined

export function windowAt(value: string | undefined): WindowAt {
  if (value === undefined || value === 'hidden') return value
  const m = /^\s*(-?\d+)\s*,\s*(-?\d+)\s*$/.exec(value)
  if (!m) throw new Error('DAYLENS_WINDOW_AT is not "x,y" or "hidden"')
  return { x: Number(m[1]), y: Number(m[2]) }
}

export function keepAside(w: BrowserWindow, at: WindowAt, misplaced: (where: string) => void): void {
  if (!at) return
  w.focus = () => void w.emit('focus')
  if (at === 'hidden') {
    let shown = false
    w.show = () => void (shown = true)
    w.hide = () => void (shown = false)
    w.isVisible = () => shown
    return
  }
  w.show = () => {
    w.showInactive()
    const [x, y] = w.getPosition()
    if (x !== at.x || y !== at.y) misplaced(`${x},${y}`)
  }
}
