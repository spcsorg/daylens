// A short pulse on whatever just succeeded, instead of swapping its label: a little swell and a ring that fades out.
// With reduced motion only the ring shows.
export function pulse(el: Element | null | undefined): void {
  if (!el) return
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const ring = 'color-mix(in srgb, var(--accent) 35%, transparent)'
  // Enterprise's motion table swells to 103%; the personal app keeps its larger swell.
  const swell = document.documentElement.dataset.edition === 'enterprise' ? 'scale(1.03)' : 'scale(1.06)'
  el.animate(
    [
      { transform: 'scale(1)', boxShadow: `0 0 0 0 ${ring}` },
      { transform: still ? 'scale(1)' : swell, offset: 0.35 },
      { transform: 'scale(1)', boxShadow: '0 0 0 8px transparent' },
    ],
    { duration: 380, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
  )
}
