/* Paths from V2's ui/Icon.tsx and the admin prototype's new icons, on the same 16-unit grid. */
const d = (p: string) => p.split("|").map((x) => `<path d="${x}"/>`).join("");
const solid = (p: string) => `<path d="${p}" fill="currentColor" stroke="none" fill-rule="evenodd"/>`;
const dot = (cx: number, cy: number, r: number) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor" stroke="none"/>`;
const rect = (x: number, y: number, w: number, h: number, r: number) =>
  `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`;
const disc = (cx: number, cy: number, r: number) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
const TRACKS = "M2.5 5H13.5M2.5 11H13.5";
const RING = "M8 13.75C11.1756 13.75 13.75 11.1756 13.75 8C13.75 4.82436 11.1756 2.25 8 2.25C4.82436 2.25 2.25 4.82436 2.25 8C2.25 11.1756 4.82436 13.75 8 13.75Z";

const outline = {
  approvals: d(RING + "|M5.5 8L7.25 9.75L10.5 6.25"),
  chevrons: d("M4.5 6L8 2.5L11.5 6M4.5 10L8 13.5L11.5 10"),
  columns: d(rect(2, 2.75, 12, 10.5, 1.25) + "|M6 2.75V13.25M10 2.75V13.25"),
  menu: d("M2 4H14M2 8H14M2 12H14"),
  sidebar: d(rect(2, 2, 12, 12, 1.25) + "|M6 2V14"),
  alert: d(RING) + solid(rect(7.2, 4.5, 1.6, 4.75, 0.8)) + dot(8, 11, 0.95),
  "arrow-right": d("M3.5 8H12.5M9 11.5L12.5 8L9 4.5"),
  briefcase: d(rect(2.25, 5, 11.5, 8.25, 1.75) + "|M6 5V3.75C6 3.2 6.45 2.75 7 2.75H9C9.55 2.75 10 3.2 10 3.75V5") + solid(rect(6.75, 8, 2.5, 2, 0.6)),
  calendar: d("M2.5 7V11.5C2.5 12.6046 3.39543 13.5 4.5 13.5H11.5C12.6046 13.5 13.5 12.6046 13.5 11.5V7|M5.5 1.5V3M10.5 1.5V3") + solid("M1.75 7.5V5.5A2.75 2.75 0 0 1 4.5 2.75H11.5A2.75 2.75 0 0 1 14.25 5.5V7.5Z"),
  check: d("M3.5 8.5L6.25 11.25L12.5 5"),
  "chevron-down": d("M3.5 6L8 10.5L12.5 6"),
  "chevron-left": d("M10 3.5L5.5 8L10 12.5"),
  "chevron-right": d("M6 3.5L10.5 8L6 12.5"),
  download: d("M8 2.75V10M4.75 7L8 10.25L11.25 7|M3 13.25H13"),
  minus: d("M4 8H12"),
  edit: d("M10.25 3.25L12.75 5.75L5.75 12.75H3.25V10.25Z"),
  globe: d(RING + "|M2.25 8H13.75M8 2.25C9.6 3.85 10.4 5.75 10.4 8C10.4 10.25 9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8C5.6 5.75 6.4 3.85 8 2.25Z"),
  overview: d("M2.5 13.5H13.5|M4.5 13.5V9.5|M11.5 13.5V6.5") + solid(rect(6.6, 3, 2.8, 10.5, 1.2)),
  plus: d("M8 3.5V12.5M3.5 8H12.5"),
  settings: d(TRACKS) + dot(10.25, 5, 2.25) + dot(5.75, 11, 2.25),
  people: d("M2.25 13.25C2.25 11.17 3.93 9.75 6 9.75C8.07 9.75 9.75 11.17 9.75 13.25|M10.5 2.9A2.25 2.25 0 1 1 10.5 7.1|M11.75 9.9C12.95 10.25 13.75 11.4 13.75 13.25") + solid(disc(6, 5, 2.5)),
  timesheet: d(rect(3, 2.75, 10, 10.75, 1.75) + "|M5.5 7.5H10.5|M5.5 10.5H8.5") + solid(rect(5.75, 1.75, 4.5, 2.25, 1)),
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
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: outline[name] }}
    />
  );
}
