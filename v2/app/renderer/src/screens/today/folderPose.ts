// Where each card of a day folder sits, measured from the reference clip. Lengths are in folder units: the folder is 367
// units wide and 294 tall, a card 305 by 202, so the whole folder scales with its cell.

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

const REST_X = [4, -10, 4]
const REST_DEG = [0.7, -1.1, 0]
const OPEN_Y: Record<number, number[]> = { 1: [22], 2: [30, 34], 3: [38, 22, 42] }

export function cardPose(index: number, count: number, s: FolderState): CardPose {
  const rank = count - 1 - index
  if (!s.open) {
    const slot = 3 - count + index
    return [REST_X[slot]!, (s.active ? 135 - rank * 18.5 : 160 - rank * 9.7) - 101, REST_DEG[slot]!, 1.01]
  }
  const offset = index - (count - 1) / 2
  const raised = s.raised === index
  return [offset * 71 * (raised ? 1.035 : 1), OPEN_Y[count]![index]! - (raised ? 33 : 0) + (s.active ? 0 : 6) - 101, offset * 11, raised ? 1 : 0.949]
}

// The pointer has to settle this long on a folder before anything moves, so a fast sweep across the month leaves it
// still. It rests until DWELL_MS before the cards fan out, and a folder left open folds LINGER_MS after the pointer leaves.
export const INTENT_MS = 120
export const DWELL_MS = 735
export const LINGER_MS = 580
