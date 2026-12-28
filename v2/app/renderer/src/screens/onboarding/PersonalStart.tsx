import type { ReactNode } from 'react'
import { Daylight } from './Daylight.tsx'
import './personal-start.css'

export function PersonalStart({ children }: { children: ReactNode }) {
  return (
    <div
      className="welcome painted personal-start"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLElement && e.target.role === 'slider') e.preventDefault()
      }}
    >
      <Daylight />
      <div className="paper-pane">{children}</div>
    </div>
  )
}
