// Damped springs measured from the day folders' reference clip, and a frame loop that moves any pose along one.
// A move starts from the pose on screen, so reversing midway never jumps.

/** The normalized step response of a damped spring; `t` is in seconds. */
function spring(decay: number, frequency: number): (t: number) => number {
  return (t) => 1 - Math.exp(-decay * t) * (Math.cos(frequency * t) + (decay / frequency) * Math.sin(frequency * t))
}

// Cards fanning out and folding back: peaks at 292 ms with about 4% overshoot, settled in about 500 ms.
export const FAN = spring(11, 10.75)
// A card raised under the pointer: peaks at 276 ms.
export const LIFT = spring(11.9, 11.4)
// The folder rising as the pointer arrives.
export const PEEK = spring(14.35, 10.1)
// The face following the pointer sideways.
export const PRESS = spring(28, 19)

export interface Posed {
  pose?: number[]
}

const running = new Map<Posed, (now: number) => boolean>()
let queued = false

function tick(): void {
  queued = false
  const now = performance.now()
  for (const [key, step] of running) if (step(now)) running.delete(key)
  if (running.size) queue()
}

function queue(): void {
  if (!queued) requestAnimationFrame(tick)
  queued = true
}

/** Moves `key` to `target` along `ease`, painting every frame; `still` (reduced motion) paints the target at once, as does
 * a first move. */
export function move(key: Posed, target: number[], paint: (pose: number[]) => void, ease: (t: number) => number, ms: number, still: boolean): void {
  const from = key.pose ?? target
  running.delete(key)
  if (key.pose && from.every((n, i) => n === target[i])) return
  const start = performance.now()
  const step = (now: number) => {
    const t = now - start
    const done = still || from === target || t >= ms
    const p = done ? 1 : ease(t / 1000)
    key.pose = target.map((v, i) => from[i]! + (v - from[i]!) * p)
    paint(key.pose)
    return done
  }
  if (!step(start)) {
    running.set(key, step)
    queue()
  }
}

/** Stops a move where it is. */
export function halt(key: Posed): void {
  running.delete(key)
}
