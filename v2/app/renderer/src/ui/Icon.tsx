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

export type EnterpriseIconName = 'ask' | 'chevron-down' | 'chevron-left' | 'chevron-right' | 'chevron-up-down' | 'close' | 'doc' | 'record' | 'settings' | 'sidebar' | 'today' | 'user' | 'week'

/** An Enterprise Desktop icon from Figma (styles/enterprise.css), in the text colour around it. */
export function EnterpriseIcon({ name, small = false }: { name: EnterpriseIconName; small?: boolean }) {
  return <span className={`ent-icon ent-icon-${name}${small ? ' ent-icon-small' : ''}`} aria-hidden="true" />
}
