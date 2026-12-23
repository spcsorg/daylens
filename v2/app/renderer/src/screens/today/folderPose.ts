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

// [x, y, bands, degrees, scale] of a card's top-left corner, from where it sits in the folder's pocket: x and y in
// folder units, and bands of one line of text each, in pixels, since the text keeps its size as the folder scales.
// Index 0 is the back card.
type CardPose = [number, number, number, number, number]

// The empty band above each row of folders, which the cards of an open folder rise into.
export const HEADROOM = 40

const REST_X = [4, -10, 4]
const REST_DEG = [0.7, -1.1, 0]
// Open, the cards stand one behind the other like a stack of passes, each a band lower than the one behind it, so every
// title shows above the card in front. The front of the folder sinks just far enough to show the front card's.
const OPEN_TOP = -33
const OPEN_X: Record<number, number[]> = { 1: [0], 2: [-5, 5], 3: [-6, 6, 0] }
const OPEN_DEG: Record<number, number[]> = { 1: [0], 2: [-0.8, 0.6], 3: [-1, 0.8, 0] }
const RAISE = 6

// `shown`: how many of the longest cards fit open; the rest hide behind the back one shown.
export function cardPose(index: number, count: number, s: FolderState, shown = count): CardPose {
  const rank = count - 1 - index
  if (!s.open) {
    const slot = 3 - count + index
    return [REST_X[slot]!, (s.active ? 135 - rank * 18.5 : 160 - rank * 9.7) - 101, 0, REST_DEG[slot]!, 1.01]
  }
  const at = Math.max(0, index - (count - shown))
  const raised = s.raised === index
  return [OPEN_X[shown]![at]!, OPEN_TOP - (raised ? RAISE : 0), at, raised ? 0 : OPEN_DEG[shown]![at]!, raised ? 1 : 0.97]
}

// The pointer has to settle this long on a folder before anything moves, so a fast sweep across the month leaves it
// still. It rests until DWELL_MS before the cards fan out, and a folder left open folds LINGER_MS after the pointer leaves.
export const INTENT_MS = 120
export const DWELL_MS = 735
export const LINGER_MS = 580
