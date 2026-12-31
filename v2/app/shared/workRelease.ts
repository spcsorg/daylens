// The newest Daylens Enterprise for one system, as the bucket keeps it beside the files and the dashboard hands it on.
export interface WorkRelease {
  version: string
  sha512: string
  size: number
  notes?: string[]
}

export type WorkPlatform = 'win32' | 'darwin'

export const releaseFile = (platform: WorkPlatform) => `daylens-enterprise/latest-${platform}.json`
// macOS updates itself from a ZIP.
export const appFile = (platform: WorkPlatform, version: string) => `daylens-enterprise/Daylens-Enterprise-${version}.${platform === 'darwin' ? 'zip' : 'exe'}`

const MOST = 6
const LONGEST = 160

/** What's new as short plain lines. A release page's own HTML, or anything else unexpected, is no notes at all. */
export function noteLines(value: unknown): string[] {
  const lines = typeof value === 'string' ? value.split('\n') : Array.isArray(value) ? value : []
  if (lines.some((l) => typeof l !== 'string' || /<[a-z/!]/i.test(l))) return []
  return (lines as string[]).map((l) => l.replace(/^\s*[-*•]\s+/, '').trim().slice(0, LONGEST)).filter(Boolean).slice(0, MOST)
}

export function workRelease(value: unknown): WorkRelease | null {
  const { version, sha512, size, notes } = (value ?? {}) as Partial<WorkRelease>
  const news = noteLines(notes)
  return typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(version) &&
    typeof sha512 === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(sha512) && Number.isSafeInteger(size) && size! > 0
    ? { version, sha512, size: size!, ...(news.length && { notes: news }) } : null
}
