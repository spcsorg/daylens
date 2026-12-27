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
