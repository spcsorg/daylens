// Text that fades out at its end only when it doesn't fit, instead of breaking off with an ellipsis. One observer
// watches every faded element, so a week of blocks costs one callback per resize, not one per block.
import { useLayoutEffect, useRef, type ElementType, type ReactNode } from 'react'

let watcher: ResizeObserver | null = null
function clipped(el: Element) {
  const over = el.scrollWidth > el.clientWidth + 3 || el.scrollHeight > el.clientHeight + 3
  if (over) el.setAttribute('data-clipped', '')
  else el.removeAttribute('data-clipped')
}
function watch(el: Element): () => void {
  watcher ??= new ResizeObserver((entries) => entries.forEach((e) => clipped(e.target)))
  watcher.observe(el)
  return () => watcher?.unobserve(el)
}

export function Fade({ as: Tag = 'span', className = '', children }: { as?: ElementType; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    clipped(el)
    return watch(el)
  }, [children])
  return (
    <Tag ref={ref} className={`fade-end ${className}`}>
      {children}
    </Tag>
  )
}
