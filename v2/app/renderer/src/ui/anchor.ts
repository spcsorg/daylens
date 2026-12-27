// Where a card opened from a block goes: beside it, never over it. Shared by the desktop hour card and the web person
// page, so both place it the same way.

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface Placement {
  left: number
  top: number
  // The block's side of the card, where it scales in from.
  from: 'left' | 'right' | 'top' | 'bottom'
  // Above or under a block, the card scrolls inside the room there rather than cover the block.
  maxHeight: number
}

/** Right of the block, top aligned, `gap` away; left when the right has no room; when neither side has, under or over
 *  it, wherever there is more room. */
export function placeBeside(block: Box, card: { width: number; height: number }, bounds: Box, gap = 12, margin = 8): Placement {
  const minLeft = bounds.left + margin
  const maxLeft = bounds.left + bounds.width - margin - card.width
  const minTop = bounds.top + margin
  const maxTop = Math.max(minTop, bounds.top + bounds.height - margin - card.height)
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi))
  const top = clamp(block.top, minTop, maxTop)
  const tall = bounds.height - 2 * margin
  const right = block.left + block.width + gap
  if (right <= maxLeft) return { left: right, top, from: 'left', maxHeight: tall }
  const left = block.left - gap - card.width
  if (left >= minLeft) return { left, top, from: 'right', maxHeight: tall }
  const x = clamp(block.left, minLeft, maxLeft)
  const below = block.top + block.height + gap
  const roomBelow = bounds.top + bounds.height - margin - below
  const roomAbove = block.top - gap - minTop
  if (card.height <= roomBelow || roomBelow >= roomAbove) return { left: x, top: below, from: 'top', maxHeight: roomBelow }
  return { left: x, top: block.top - gap - Math.min(card.height, roomAbove), from: 'bottom', maxHeight: roomAbove }
}
