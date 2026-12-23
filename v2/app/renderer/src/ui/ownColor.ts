// The colour a site or app is known by, read from its icon. One with no colour of its own (X, GitHub, or no icon at all)
// always gets the same one of the project colours, so its bars look alike everywhere.
import { useEffect, useState } from 'react'
import { siteHost } from '../../../shared/sites.ts'

interface Named {
  name: string
  app_id: string | null
  site: string | null
}

/** Where the icon of a site, else of an app, is. */
export const iconSrc = (of: { app_id: string | null; site: string | null }) => (of.site ? `daylens-icon://site/${encodeURIComponent(siteHost(of.site))}` : of.app_id && `daylens-icon://app/${encodeURIComponent(of.app_id)}`)

const SIZE = 24
const PROJECTS = 6
const known = new Map<string, Promise<string>>()

const steady = (name: string) => `var(--project-${([...name.toLowerCase()].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 7) % PROJECTS) + 1})`

/** The average of the hue there is most of, or null when hardly any of it is coloured. */
export function mainColor(pixels: Uint8ClampedArray): [number, number, number] | null {
  const hues = Array.from({ length: 12 }, () => [0, 0, 0, 0] as [number, number, number, number])
  let solid = 0
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b, a] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!, pixels[i + 3]!]
    if (a < 128) continue
    solid++
    const max = Math.max(r, g, b)
    const range = max - Math.min(r, g, b)
    if (max < 60 || range / max < 0.3) continue
    const at = max === r ? (g - b) / range + 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4
    const hue = hues[Math.round(at * 2) % 12]!
    for (const [k, v] of [r, g, b, 1].entries()) hue[k]! += v
  }
  const [r, g, b, n] = hues.reduce((x, h) => (h[3] > x[3] ? h : x))
  return n > solid * 0.08 ? [Math.round(r / n), Math.round(g / n), Math.round(b / n)] : null
}

const keyOf = (of: Named) => `${of.site ?? of.app_id}`

async function read(of: Named): Promise<string> {
  const src = iconSrc(of)
  try {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.src = src!
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE })
    const draw = canvas.getContext('2d')!
    draw.drawImage(image, 0, 0, SIZE, SIZE)
    const rgb = mainColor(draw.getImageData(0, 0, SIZE, SIZE).data)
    // One lightness for all of them, so none shouts and each reads on light and dark.
    if (rgb) return `oklch(from rgb(${rgb.join(' ')}) 0.64 clamp(0.09, c, 0.18) h)`
  } catch {
    // No icon yet: one that arrives later is read then.
    known.delete(keyOf(of))
  }
  return steady(of.name)
}

/** Undefined until it is known. */
export function useOwnColor(of: Named | null): string | undefined {
  const [color, setColor] = useState<{ key: string; color: string }>()
  const key = of && keyOf(of)
  useEffect(() => {
    if (!of || !key) return
    let here = true
    if (!known.has(key)) known.set(key, read(of))
    void known.get(key)!.then((c) => here && setColor({ key, color: c }))
    return () => {
      here = false
    }
  }, [key])
  return color?.key === key ? color?.color : undefined
}
