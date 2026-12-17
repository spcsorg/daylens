// A side pane's width, dragged by its edge and kept in localStorage. While dragging the width follows the pointer
// with no transition; on release the pane settles to a width inside its limits with the window's spring.
import { useCallback, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { dragWidth, releaseWidth, storedWidth, type Pane } from './panes.ts'

export function usePane(pane: Pane, edge: 'left' | 'right', onCollapse?: () => void) {
  const [width, setWidth] = useState(() => storedWidth(localStorage.getItem(pane.key), pane))
  const [dragging, setDragging] = useState(false)

  const start = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      const x0 = e.clientX
      const w0 = width
      let raw = w0
      setDragging(true)
      const move = (m: PointerEvent) => {
        raw = w0 + (edge === 'right' ? m.clientX - x0 : x0 - m.clientX)
        setWidth(dragWidth(raw, pane))
      }
      const end = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
        setDragging(false)
        const settled = releaseWidth(raw, pane)
        setWidth(settled.width)
        localStorage.setItem(pane.key, String(settled.width))
        if (settled.collapsed) onCollapse?.()
      }
      // On the window, so the drag still ends if the handle unmounts mid-drag (Cmd/Ctrl+J closing Ask).
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
    },
    [edge, onCollapse, pane, width],
  )

  const reset = useCallback(() => {
    setWidth(pane.initial)
    localStorage.removeItem(pane.key)
  }, [pane])

  return { width, dragging, start, reset }
}
