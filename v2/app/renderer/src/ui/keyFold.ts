// A saved key folds into four dots: the first two and the last two stay, the ones between leave from the centre out, and
// the last two slide in beside the first while the line under the field closes. All of it is over in 390ms, before what
// the key was for goes ahead.
export const FOLD = { fade: 140, spread: 160, slideAt: 160, slide: 230, closeAt: 270, close: 120, glide: 240 }

/** When each dot of a masked key starts to leave, in ms; null for the four that stay. */
export function foldDelays(count: number): (number | null)[] {
  const centre = (count - 1) / 2
  const far = Math.max(0, centre - 2)
  return Array.from({ length: count }, (_, i) => (i < 2 || i >= count - 2 ? null : far ? Math.round((FOLD.spread * Math.abs(i - centre)) / far) : 0))
}
