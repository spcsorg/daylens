// The newest Daylens Enterprise for one system, as the bucket keeps it beside the files and the dashboard hands it on.
export interface WorkRelease {
  version: string
  sha512: string
  size: number
}

export type WorkPlatform = 'win32' | 'darwin'

export const releaseFile = (platform: WorkPlatform) => `daylens-enterprise/latest-${platform}.json`
// macOS updates itself from a ZIP.
export const appFile = (platform: WorkPlatform, version: string) => `daylens-enterprise/Daylens-Enterprise-${version}.${platform === 'darwin' ? 'zip' : 'exe'}`

export function workRelease(value: unknown): WorkRelease | null {
  const { version, sha512, size } = (value ?? {}) as Partial<WorkRelease>
  return typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(version) &&
    typeof sha512 === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(sha512) && Number.isSafeInteger(size) && size! > 0
    ? { version, sha512, size: size! } : null
}
