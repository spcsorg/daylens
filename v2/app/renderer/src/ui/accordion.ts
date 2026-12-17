// An hour opens like an accordion: what's in it grows to its height while it blurs in, and the hour that was open
// closes the same way at the same time, its text gone first. Matched to the FAQ clip: about 300ms, eased out, no overshoot.
export const ACCORDION = { ms: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }

/** Keyframes for what's in an hour opening to `height` (its padding below included), or closing from it. With reduced
 * motion an hour closes at once and what's in the one opening only fades in. */
export function accordionFrames(height: number, padding: number, opening: boolean, still: boolean): Keyframe[] {
  if (still) return [{ opacity: 0 }, { opacity: 1 }]
  const shut = { height: '0px', paddingBottom: '0px', opacity: 0, filter: 'blur(4px)' }
  const full = { height: `${height}px`, paddingBottom: `${padding}px`, opacity: 1, filter: 'blur(0)' }
  return opening ? [shut, { opacity: 0.6, offset: 0.35 }, full] : [full, { opacity: 0, filter: 'blur(4px)', offset: 0.25 }, shut]
}
