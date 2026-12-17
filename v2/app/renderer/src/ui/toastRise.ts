// An Undo toast rises from the row that changed, entrance only, with no overshoot.
export const RISE = { ms: 250, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }

/** Where a toast starts when it rises from a row: its centre on the row's centre, a little smaller. */
export function riseFrom(row: DOMRect, toast: DOMRect): { dx: number; dy: number; scale: number } {
  return { dx: row.left + row.width / 2 - (toast.left + toast.width / 2), dy: row.top + row.height / 2 - (toast.top + toast.height / 2), scale: 0.92 }
}
