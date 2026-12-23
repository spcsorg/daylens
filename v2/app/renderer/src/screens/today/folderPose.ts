// Where each card of a day folder sits, measured from the reference clip. Lengths are in folder units: the folder is 367
// units wide and 294 tall, a card 305 by 202, so the whole folder scales with its cell. Open, the cards stay inside their
// own cell and the HEADROOM above it, so they never cover a neighbour or the weekday names.

export interface FolderState {
  // The pointer or focus is on the folder: it rises and its cards part.
  active: boolean
  // The cards are fanned out.
  open: boolean
  // The card under the pointer or focus, raised to the front.
  raised: number | null
}

// [x, y, degrees, scale] of a card's top-left corner, from where it sits in the folder's pocket. Index 0 is the back card.
type CardPose = [number, number, number, number]

// The empty band above each row of folders, which the cards of an open folder rise into.
export const HEADROOM = 40
// How far the face sinks into the pocket when the folder opens, so the front card shows its title and time; what sinks
// below the folder is cut off.
export const FACE_DROP = 70

const REST_X = [4, -10, 4]
const REST_DEG = [0.7, -1.1, 0]
// Open, the cards stand one behind the other like a stack of passes, each showing its title above the one in front.
const OPEN_Y: Record<number, number[]> = { 1: [50], 2: [-14, 70], 3: [-32, 30, 92] }
const OPEN_X: Record<number, number[]> = { 1: [0], 2: [-6, 6], 3: [-8, 8, 0] }
const OPEN_DEG: Record<number, number[]> = { 1: [0], 2: [-1, 0.8], 3: [-1.2, 1, 0] }
const RAISE = 8

export function cardPose(index: number, count: number, s: FolderState): CardPose {
  const rank = count - 1 - index
  if (!s.open) {
    const slot = 3 - count + index
    return [REST_X[slot]!, (s.active ? 135 - rank * 18.5 : 160 - rank * 9.7) - 101, REST_DEG[slot]!, 1.01]
  }
  const raised = s.raised === index
  return [OPEN_X[count]![index]!, OPEN_Y[count]![index]! - (raised ? RAISE : 0), raised ? 0 : OPEN_DEG[count]![index]!, raised ? 1 : 0.97]
}

// The pointer has to settle this long on a folder before anything moves, so a fast sweep across the month leaves it
// still. It rests until DWELL_MS before the cards fan out, and a folder left open folds LINGER_MS after the pointer leaves.
export const INTENT_MS = 120
export const DWELL_MS = 735
export const LINGER_MS = 580
