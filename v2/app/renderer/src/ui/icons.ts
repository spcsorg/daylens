// Daylens icons, drawn as SF Symbols are: one 1.5 stroke on a 16 grid in currentColor, rounded ends, and a circle a
// little larger than a square so the two look the same size. Only details too small to stroke (a bubble's dots, the
// sliders' knobs when filled) are solid. The sidebar swaps to the filled set for the screen you're on.

const d = (paths: string) => paths.split('|').map((p) => `<path d="${p}"/>`).join('')
const solid = (paths: string) => `<path d="${paths}" fill="currentColor" stroke="none" fill-rule="evenodd"/>`
const dot = (cx: number, cy: number, r: number) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor" stroke="none"/>`
const ring = (cx: number, cy: number, r: number) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`

const rect = (x: number, y: number, w: number, h: number, r: number) => `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`
const square = (x: number, y: number, s: number, r: number) => rect(x, y, s, s, r)
const disc = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`

const RING = disc(8, 8, 6)
// Hands at three o'clock as one L, so the filled clock can knock it out in one piece.
const HANDS = 'M7.25 5a.75.75 0 0 1 1.5 0V7.25h2.25a.75.75 0 0 1 0 1.5H8A.75.75 0 0 1 7.25 8Z'
const BUBBLE = 'M2.25 4.75A2 2 0 0 1 4.25 2.75H11.75A2 2 0 0 1 13.75 4.75V9A2 2 0 0 1 11.75 11H7.5L4.5 13.5V11H4.25A2 2 0 0 1 2.25 9Z'
const BUBBLE_DOTS = [disc(5.25, 6.875, 0.875), disc(8, 6.875, 0.875), disc(10.75, 6.875, 0.875)].join(' ')
const TILES = [[2.25, 2.25], [9, 2.25], [2.25, 9], [9, 9]] as const

export const svgs = {
  'alert': d(RING + '|M8 4.75V8.5') + dot(8, 11, 0.875),
  'apps': d(TILES.map(([x, y]) => square(x, y, 4.75, 1.25)).join('|')),
  'arrow-right': d('M3.5 8H12.5M9 11.5L12.5 8L9 4.5'),
  'ask': d(BUBBLE) + solid(BUBBLE_DOTS),
  'calendar': d(rect(2.25, 3, 11.5, 10.75, 2) + '|M2.25 6.5H13.75|M5.25 1.75V4.25M10.75 1.75V4.25'),
  'check': d('M3.5 8.5L6.25 11.25L12.5 5'),
  'clients': d(rect(2, 5, 12, 8.5, 2) + '|M5.75 5V3.75A1.25 1.25 0 0 1 7 2.5H9A1.25 1.25 0 0 1 10.25 3.75V5|M2 9H14'),
  'directory': d(disc(6, 5, 2.5) + '|M1.75 13.5V12A2.5 2.5 0 0 1 4.25 9.5H7.75A2.5 2.5 0 0 1 10.25 12V13.5|M11 2.75A2.5 2.5 0 0 1 11 7.25|M12 9.75Q14 10.25 14 12.5V13.5'),
  'timesheets': d(RING + '|M5.5 8L7.25 9.75L10.5 6.25'),
  'reports': d('M2 2V14H14|M5 10.5V7M8.5 10.5V4M12 10.5V8.5'),
  'compose': d('M7.25 3H4.25A2 2 0 0 0 2.25 5V11.75A2 2 0 0 0 4.25 13.75H11A2 2 0 0 0 13 11.75V8.75|M11.9 2.1A1.35 1.35 0 0 1 13.9 4.1L8.5 9.5L6 10L6.5 7.5Z'),
  'copy': d(rect(5.5, 5.5, 8, 8, 1.75) + '|M10.5 5.5V4.25C10.5 3.2835 9.7165 2.5 8.75 2.5H4.25C3.2835 2.5 2.5 3.2835 2.5 4.25V8.75C2.5 9.7165 3.2835 10.5 4.25 10.5H5.5'),
  'chevron-down': d('M3.5 6L8 10.5L12.5 6'),
  'chevron-left': d('M10 3.5L5.5 8L10 12.5'),
  'chevron-right': d('M6 3.5L10.5 8L6 12.5'),
  'doc': d('M9.25 2H4.75A1.5 1.5 0 0 0 3.25 3.5V12.5A1.5 1.5 0 0 0 4.75 14H11.25A1.5 1.5 0 0 0 12.75 12.5V5.5ZM9.25 2V5.5H12.75'),
  'enter': d('M12.5 3.5V8A1.5 1.5 0 0 1 11 9.5H3.5M6.25 6.75L3.5 9.5L6.25 12.25'),
  'eye-off': d('M2.5 2.5L13.5 13.5M6.6 6.6C6.31114 6.98514 6.1709 7.46156 6.20503 7.94178C6.23916 8.422 6.44536 8.87379 6.78579 9.21421C7.12621 9.55464 7.578 9.76084 8.05822 9.79497C8.53844 9.8291 9.01486 9.68886 9.4 9.4M4.3 4.9C3.2 5.7 2.4 6.8 2 8C2.9 10.6 5.2 12.5 8 12.5C9.1 12.5 10.1 12.2 11 11.7M7 3.6C7.3 3.6 7.7 3.5 8 3.5C10.8 3.5 13.1 5.4 14 8C13.7 8.8 13.3 9.6 12.7 10.2'),
  'globe': d(RING + '|M2 8H14M8 2C9.6 3.6 10.4 5.6 10.4 8C10.4 10.4 9.6 12.4 8 14C6.4 12.4 5.6 10.4 5.6 8C5.6 5.6 6.4 3.6 8 2Z'),
  'history': d('M2 8A6 6 0 1 0 3.83 3.69L2 5.5M2 2.25V5.5H5.25|M8 4.75V8L10.25 9.25'),
  'lock': d('M5.5 7V5.25C5.5 3.86929 6.61929 2.75 8 2.75C9.38071 2.75 10.5 3.86929 10.5 5.25V7|' + rect(3, 7, 10, 7, 2)),
  'mic': d('M8 2A2 2 0 0 1 10 4V7.25A2 2 0 0 1 6 7.25V4A2 2 0 0 1 8 2Z|M3.5 7.25A4.5 4.5 0 0 0 12.5 7.25M8 11.75V14'),
  'more': dot(3.75, 8, 1.1) + dot(8, 8, 1.1) + dot(12.25, 8, 1.1),
  'open': d('M12.5 9.5V3.5H6.5M12.5 3.5L4 12'),
  // Two bars, as SF Symbols draws pause: a glyph with no outline form.
  'pause': solid(rect(4.25, 3, 2.75, 10, 1.375) + rect(9, 3, 2.75, 10, 1.375)),
  'plus': d('M8 3.25V12.75M3.25 8H12.75'),
  'search': d(disc(7, 7, 4.75) + '|M10.5 10.5L13.75 13.75'),
  'send': d('M2.5 2.75L13.75 8L2.5 13.25L4.5 8Z|M4.5 8H13.75'),
  'settings': d('M2.25 5H8.25M12.25 5H13.75M2.25 11H3.75M7.75 11H13.75') + ring(10.25, 5, 2) + ring(5.75, 11, 2),
  'spinner': d('M8 2C9.18669 2 10.3467 2.35189 11.3334 3.01118C12.3201 3.67047 13.0892 4.60754 13.5433 5.7039C13.9974 6.80026 14.1162 8.00666 13.8847 9.17054C13.6532 10.3344 13.0818 11.4035 12.2426 12.2426C11.4035 13.0818 10.3344 13.6532 9.17054 13.8847C8.00666 14.1162 6.80026 13.9974 5.7039 13.5433C4.60754 13.0892 3.67047 12.3201 3.01118 11.3334C2.35189 10.3467 2 9.18669 2 8'),
  'today': d(RING + '|M8 4.75V8H10.75'),
  'pencil': d('M10.25 2.75L13.25 5.75L5.75 13.25H2.75V10.25Z|M8.75 4.25L11.75 7.25'),
  'trash': d('M2.75 4.25H13.25|M6.25 4.25V2.75H9.75V4.25|M4 4.25L4.7 12.4A1.5 1.5 0 0 0 6.2 13.75H9.8A1.5 1.5 0 0 0 11.3 12.4L12 4.25'),
  'user': d(disc(8, 5.25, 2.75) + '|M2.75 13.75V13A3 3 0 0 1 5.75 10H10.25A3 3 0 0 1 13.25 13V13.75'),
  'x': d('M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5'),
} as const

export type IconName = keyof typeof svgs

// The sidebar's current screen: the same outline, solid, its details knocked out.
export const filled: Partial<Record<IconName, string>> = {
  'today': solid(disc(8, 8, 6.75) + HANDS),
  'apps': solid(TILES.map(([x, y]) => square(x - 0.75, y - 0.75, 6.25, 2)).join(' ')),
  'ask': d(BUBBLE) + solid(BUBBLE + BUBBLE_DOTS),
  'settings': d('M2.25 5H13.75M2.25 11H13.75') + dot(10.25, 5, 2.75) + dot(5.75, 11, 2.75),
}
