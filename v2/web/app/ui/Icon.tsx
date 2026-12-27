/* Paths from V2's ui/Icon.tsx, the admin prototype and the Polished kit, on the same 16-unit grid. */
const d = (p: string) => p.split("|").map((x) => `<path d="${x}"/>`).join("");
const solid = (p: string) => `<path d="${p}" fill="currentColor" stroke="none" fill-rule="evenodd"/>`;
const dot = (cx: number, cy: number, r: number) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor" stroke="none"/>`;
const rect = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
const TRACKS = "M2.5 5H13.5M2.5 11H13.5";
const RING = "M8 13.75C11.1756 13.75 13.75 11.1756 13.75 8C13.75 4.82436 11.1756 2.25 8 2.25C4.82436 2.25 2.25 4.82436 2.25 8C2.25 11.1756 4.82436 13.75 8 13.75Z";

const outline = {
  ask: d("M5.27 13.33A6 6 0 1 0 2.67 10.73L1.33 14.67Z"),
  approvals: d("M14 8A6 6 0 1 1 2 8A6 6 0 0 1 14 8Z|M5.67 8L7.33 9.67L10.67 6.33"),
  chevrons: d("M4.67 10L8 13.33L11.33 10M4.67 6L8 2.67L11.33 6"),
  columns: d(rect(2, 2.67, 12, 10.67, 1.33) + "|M6 2.67V13.33M10 2.67V13.33"),
  grid: d(rect(2, 2, 4.67, 6, 0.67) + "|" + rect(9.33, 2, 4.67, 3.33, 0.67) + "|" + rect(9.33, 8, 4.67, 6, 0.67) + "|" + rect(2, 10.67, 4.67, 3.33, 0.67)),
  clipboard: d(rect(5.33, 1.33, 5.33, 2.67, 0.67) + "|M10.67 2.67H12A1.33 1.33 0 0 1 13.33 4V13.33A1.33 1.33 0 0 1 12 14.67H4A1.33 1.33 0 0 1 2.67 13.33V4A1.33 1.33 0 0 1 4 2.67H5.33|M6 9.33L7.33 10.67L10 8"),
  chart: d("M2 2V14H14|M4.67 10.67V7.33M8 10.67V4.67M11.33 10.67V8.67"),
  doc: d("M9.33 1.33H4A1.33 1.33 0 0 0 2.67 2.67V13.33A1.33 1.33 0 0 0 4 14.67H12A1.33 1.33 0 0 0 13.33 13.33V5.33Z|M9.33 1.33V5.33H13.33"),
  search: d("M7.33 12.67A5.33 5.33 0 1 0 7.33 2A5.33 5.33 0 0 0 7.33 12.67Z|M14 14L11.1 11.1"),
  menu: d("M2 4H14M2 8H14M2 12H14"),
  sidebar: d(rect(2, 2, 12, 12, 1.33) + "|M6 2V14"),
  alert: d(RING) + solid(rect(7.2, 4.5, 1.6, 4.75, 0.8)) + dot(8, 11, 0.95),
  "arrow-right": d("M3.5 8H12.5M9 11.5L12.5 8L9 4.5"),
  link: d("M6.67 8.67A3.33 3.33 0 0 0 11.69 9.03L13.69 7.03A3.33 3.33 0 0 0 8.98 2.31L7.83 3.45|M9.33 7.33A3.33 3.33 0 0 0 4.31 6.97L2.31 8.97A3.33 3.33 0 0 0 7.02 13.69L8.16 12.55"),
  briefcase: d(rect(2.25, 5, 11.5, 8.25, 1.75) + "|M6 5V3.75C6 3.2 6.45 2.75 7 2.75H9C9.55 2.75 10 3.2 10 3.75V5") + solid(rect(6.75, 8, 2.5, 2, 0.6)),
  calendar: d("M2.5 7V11.5C2.5 12.6046 3.39543 13.5 4.5 13.5H11.5C12.6046 13.5 13.5 12.6046 13.5 11.5V7|M5.5 1.5V3M10.5 1.5V3") + solid("M1.75 7.5V5.5A2.75 2.75 0 0 1 4.5 2.75H11.5A2.75 2.75 0 0 1 14.25 5.5V7.5Z"),
  check: d("M3.5 8.5L6.25 11.25L12.5 5"),
  "chevron-down": d("M3.5 6L8 10.5L12.5 6"),
  "chevron-left": d("M10 3.5L5.5 8L10 12.5"),
  "chevron-right": d("M6 3.5L10.5 8L6 12.5"),
  download: d("M8 2.75V10M4.75 7L8 10.25L11.25 7|M3 13.25H13"),
  lock: d(rect(3.25, 7, 9.5, 6.5, 1.5) + "|M5.25 7V5A2.75 2.75 0 0 1 10.75 5V7"),
  upload: d("M8 10.25V3M4.75 6.25L8 3L11.25 6.25|M3 13.25H13"),
  clock: d(RING + "|M8 4.75V8L10.25 9.5"),
  info: d(RING + "|M8 7.5V11") + dot(8, 5.1, 0.85),
  minus: d("M4 8H12"),
  edit: d("M10.25 3.25L12.75 5.75L5.75 12.75H3.25V10.25Z"),
  flag: d("M3.5 14V2.75H12.5L10.5 5.75L12.5 8.75H3.5"),
  globe: d(RING + "|M2.25 8H13.75M8 2.25C9.6 3.85 10.4 5.75 10.4 8C10.4 10.25 9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8C5.6 5.75 6.4 3.85 8 2.25Z"),
  plus: d("M8 3.5V12.5M3.5 8H12.5"),
  settings: d(TRACKS) + dot(10.25, 5, 2.25) + dot(5.75, 11, 2.25),
  eye: d("M1.5 8C2.8 5.2 5.2 3.5 8 3.5C10.8 3.5 13.2 5.2 14.5 8C13.2 10.8 10.8 12.5 8 12.5C5.2 12.5 2.8 10.8 1.5 8Z|M10 8A2 2 0 1 1 6 8A2 2 0 0 1 10 8Z"),
  people: d("M10.67 14V12.67A2.67 2.67 0 0 0 8 10H4A2.67 2.67 0 0 0 1.33 12.67V14|M8.67 4.67A2.67 2.67 0 1 1 3.33 4.67A2.67 2.67 0 0 1 8.67 4.67Z|M14.67 14V12.67A2.67 2.67 0 0 0 12.67 10.09M10.67 2.09A2.67 2.67 0 0 1 10.67 7.25"),
  x: d("M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5"),
};

export type IconName = keyof typeof outline;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={7 / 6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: outline[name] }}
    />
  );
}
