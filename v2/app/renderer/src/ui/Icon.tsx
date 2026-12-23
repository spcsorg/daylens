import type { SVGProps } from 'react'
import { filled, svgs, type IconName } from './icons.ts'

export type { IconName }

export function Icon({ name, size = 16, filled: fill = false, ...rest }: { name: IconName; size?: number; filled?: boolean } & SVGProps<SVGSVGElement>) {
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
      {...rest}
      dangerouslySetInnerHTML={{ __html: (fill && filled[name]) || svgs[name] }}
    />
  )
}

/** The Daylens mark: the ring is the day, the amber dot is now. */
export function Mark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M16 27C22.0751 27 27 22.0751 27 16C27 9.92487 22.0751 5 16 5C9.92487 5 5 9.92487 5 16C5 22.0751 9.92487 27 16 27Z" stroke="var(--text)" strokeWidth="3.5" />
      <circle cx="8.2" cy="8.2" r="6" fill="var(--accent)" stroke="var(--bg-window)" strokeWidth="2.5" />
    </svg>
  )
}

export type EnterpriseIconName = 'ask' | 'chevron-down' | 'chevron-left' | 'chevron-right' | 'chevron-up-down' | 'close' | 'doc' | 'record' | 'settings' | 'sidebar' | 'today' | 'user' | 'week'

/** An Enterprise Desktop icon from Figma (styles/enterprise.css), in the text colour around it. */
export function EnterpriseIcon({ name, small = false }: { name: EnterpriseIconName; small?: boolean }) {
  return <span className={`ent-icon ent-icon-${name}${small ? ' ent-icon-small' : ''}`} aria-hidden="true" />
}
