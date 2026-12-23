// Text cut after its last whole word that fits in its lines, with an ellipsis, as Mail and Things cut a preview; CSS
// line-clamp alone cuts mid-word. The words are drawn here rather than by React; once cut, the whole text stays for
// screen readers, and only then, so the text is never on the page twice. One observer watches every clamp's container, so a day of cards costs one callback per resize.
import { useLayoutEffect, useRef } from 'react'

const fits = (el: HTMLElement) => el.scrollHeight <= el.clientHeight + 1

/** Sets `text` in `el`, cut at a word so it fits; `el` clamps its own lines in CSS. Says whether it was cut. */
export function fitWords(el: HTMLElement, text: string): boolean {
  el.textContent = text
  if (fits(el)) return false
  const words = text.split(/(?<=\s)/)
  const shown = (n: number) => `${words.slice(0, n).join('').trimEnd().replace(/[\s,;:.–—-]+$/u, '')}…`
  let [lo, hi] = [1, words.length - 1]
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    el.textContent = shown(mid)
    if (fits(el)) lo = mid
    else hi = mid - 1
  }
  el.textContent = shown(lo)
  return true
}

function fit(el: HTMLElement, whole: HTMLElement, text: string): void {
  const cut = fitWords(el, text)
  if (cut) el.setAttribute('aria-hidden', 'true')
  else el.removeAttribute('aria-hidden')
  whole.textContent = cut ? text : ''
}

// Each clamp's container, whose width doesn't follow the words, and the clamps in it.
const fitted = new Map<Element, Set<() => void>>()
let watcher: ResizeObserver | null = null

export function Clamp({ className = '', children }: { className?: string; children: string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const whole = useRef<HTMLSpanElement>(null)
  const text = useRef(children)
  text.current = children
  // After every render, not only a new text: what sits beside it on the line can change its room.
  useLayoutEffect(() => fit(ref.current!, whole.current!, children))
  useLayoutEffect(() => {
    const el = ref.current!
    const box = el.parentElement!
    const refit = () => fit(el, whole.current!, text.current)
    watcher ??= new ResizeObserver((entries) => entries.forEach((e) => fitted.get(e.target)?.forEach((f) => f())))
    if (!fitted.has(box)) {
      fitted.set(box, new Set())
      watcher.observe(box)
    }
    fitted.get(box)!.add(refit)
    return () => {
      const all = fitted.get(box)!
      all.delete(refit)
      if (all.size) return
      fitted.delete(box)
      watcher?.unobserve(box)
    }
  }, [])
  return (
    <>
      <span ref={ref} className={`clamp ${className}`} />
      <span ref={whole} className="visually-hidden" />
    </>
  )
}
