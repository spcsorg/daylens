// Where the window opens: where it last was, moved and shrunk only as far as today's screens need. A 1366x768 laptop at
// 125% has 1093x576 to give, less than the size Daylens would like.
import type { Rectangle } from 'electron'
import type { Bounds } from './handOver.ts'

const SIZE = { width: 1120, height: 720 }
const LEAST = { width: 880, height: 560 }

const holds = (area: Rectangle, x: number, y: number) => x >= area.x && y >= area.y && x <= area.x + area.width && y <= area.y + area.height

/** `area`: the room on the screen it opens on. `areas`: every screen's, for a window across two of them. */
export function windowPlace(area: Rectangle, areas: Rectangle[], last?: Bounds): Bounds & { minWidth: number; minHeight: number } {
  const minWidth = Math.min(LEAST.width, area.width)
  const minHeight = Math.min(LEAST.height, area.height)
  if (last && last.width >= minWidth && last.height >= minHeight) {
    const { x, y, width, height } = last
    const whole = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].every(([cx, cy]) => areas.some((a) => holds(a, cx!, cy!)))
    if (whole) return { ...last, minWidth, minHeight }
  }
  const { width: wide, height: high } = last ?? SIZE
  const width = Math.min(Math.max(wide, minWidth), area.width)
  const height = Math.min(Math.max(high, minHeight), area.height)
  const inside = (at: number, from: number, room: number) => Math.max(from, Math.min(at, from + room))
  return {
    x: inside(last?.x ?? area.x + Math.round((area.width - width) / 2), area.x, area.width - width),
    y: inside(last?.y ?? area.y + Math.round((area.height - height) / 2), area.y, area.height - height),
    width,
    height,
    ...(last?.maximized && { maximized: true }),
    minWidth,
    minHeight,
  }
}
