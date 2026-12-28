// What personal Daylens needs to install Daylens Enterprise, and the signature that says a release is ours. The dashboard
// hands a release out only when the signature holds, and personal Daylens checks it again for itself.
import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { workRelease, type WorkPlatform, type WorkRelease } from './workRelease.ts'

/** Where personal Daylens asks for the current Enterprise. */
export const INSTALL_SOURCE = 'https://daylens.christian-tonny.dev/api/desktop/enterprise-install'

/**
 * The public halves of the release keys, each the base64 of its SPKI bytes. The private halves are made and kept on the
 * release machine, never in this repository, CI or Drive. While this is empty no install is offered.
 * docs/operations/mac-enterprise.md says how to make a key and how to replace one.
 */
export const RELEASE_KEYS: readonly string[] = []

/** The first Enterprise that can share a computer with personal Daylens. Nothing older is installed or opened. */
export const FIRST_VERSION = '2.0.0-beta.4'

/** Apple's team for Daylens: the Mac app must be Enterprise, signed by it. */
export const MAC_REQUIREMENT = 'anchor apple generic and identifier "com.daylens.enterprise" and certificate leaf[subject.OU] = "89GWQHBSD6"'

export type SignedRelease = WorkRelease & { signature: string }

// Names the app and the system, so a signature for one release can't pass for another.
const signedText = (platform: WorkPlatform, r: WorkRelease) =>
  Buffer.from(['daylens-enterprise-release', '1', 'com.daylens.enterprise', platform, r.version, String(r.size), r.sha512].join('\n'))

export function signRelease(platform: WorkPlatform, release: WorkRelease, privateKey: string | KeyObject): SignedRelease {
  return { ...release, signature: sign(null, signedText(platform, release), privateKey).toString('base64') }
}

/** The release, when one of the keys signed it for this system. */
export function signedRelease(platform: WorkPlatform, value: unknown, keys: readonly string[] = RELEASE_KEYS): SignedRelease | null {
  const release = workRelease(value)
  const { signature } = (value ?? {}) as Partial<SignedRelease>
  if (!release || typeof signature !== 'string') return null
  const text = signedText(platform, release)
  const ours = keys.some((key) => {
    try {
      return verify(null, text, createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(signature, 'base64'))
    } catch {
      return false
    }
  })
  return ours ? { ...release, signature } : null
}

/** Whether version `a` is `b` or later. */
export function atLeast(a: string, b: string): boolean {
  const read = (version: string) => {
    const [numbers, ...pre] = version.split('-')
    return { numbers: numbers!.split('.').map(Number), pre: pre.join('-') }
  }
  const x = read(a), y = read(b)
  for (let i = 0; i < 3; i++) if (x.numbers[i] !== y.numbers[i]) return x.numbers[i]! > y.numbers[i]!
  // A release comes after its betas.
  if (!x.pre || !y.pre) return !x.pre
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) >= 0
}
