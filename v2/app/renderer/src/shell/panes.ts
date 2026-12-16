// The widths of the two side panes, the rail and Ask Daylens: where a drag can take them, how they give past their
// limits, and what is kept between launches. Pure, so the arithmetic is tested without a window.

export interface Pane {
  key: string
  min: number
  max: number
  initial: number
  // Dragging this far under min collapses the pane on release, as Finder and VS Code sidebars do.
  collapseBelow?: number
}

export const RAIL: Pane = { key: 'daylens.railWidth', min: 200, max: 320, initial: 232, collapseBelow: 140 }
export const ASK: Pane = { key: 'daylens.askWidth', min: 320, max: 560, initial: 360 }
export const RAIL_COLLAPSED = 56

// Past a limit the pane follows the pointer at a fifth of its speed, and never more than 24px, then springs back.
const GIVE = 0.2
const GIVE_MAX = 24

export function dragWidth(raw: number, pane: Pane): number {
  if (raw > pane.max) return pane.max + Math.min(GIVE_MAX, (raw - pane.max) * GIVE)
  if (raw < pane.min) return pane.min - Math.min(GIVE_MAX, (pane.min - raw) * GIVE)
  return raw
}

export function releaseWidth(raw: number, pane: Pane): { width: number; collapsed: boolean } {
  if (pane.collapseBelow !== undefined && raw < pane.collapseBelow) return { width: pane.min, collapsed: true }
  return { width: Math.min(pane.max, Math.max(pane.min, Math.round(raw))), collapsed: false }
}

/** A stored width, or the pane's own when nothing usable was kept. */
export function storedWidth(value: string | null, pane: Pane): number {
  const n = Number(value)
  return value !== null && Number.isFinite(n) && n >= pane.min && n <= pane.max ? n : pane.initial
}
