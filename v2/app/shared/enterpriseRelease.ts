// What personal Daylens needs to install Daylens Enterprise, and the signature that says a release is ours. The dashboard
// hands a release out only when the signature holds, and personal Daylens checks it again for itself.
import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { workRelease, type WorkPlatform, type WorkRelease } from './workRelease.ts'

/** Where personal Daylens asks for the current Enterprise. */
export const INSTALL_SOURCE = 'https://daylens.christian-tonny.dev/api/desktop/enterprise-install'

// Only the SHA-256 fingerprints of trusted Ed25519 signers belong here. See docs/operations/mac-enterprise.md.
export const RELEASE_PINS: readonly string[] = ['92bf8d441e8d1b22e1692784e0ab06fd5afae1da5e9d015f74e34ec7098bef9f']

export const fingerprint = (der: Uint8Array) => createHash('sha256').update(der).digest('hex')

/** The first Enterprise that can share a computer with personal Daylens. Nothing older is installed or opened. */
export const FIRST_VERSION = '2.0.0-beta.4'

/** Apple's team for Daylens: the Mac app must be Enterprise, signed by it. */
export const MAC_REQUIREMENT = 'anchor apple generic and identifier "com.daylens.enterprise" and certificate leaf[subject.OU] = "89GWQHBSD6"'

export type SignedRelease = WorkRelease & { signature: string; publicKey: string }

// Names the app and the system, so a signature for one release can't pass for another.
const signedText = (platform: WorkPlatform, r: WorkRelease) =>
  Buffer.from(['daylens-enterprise-release', '1', 'com.daylens.enterprise', platform, r.version, String(r.size), r.sha512].join('\n'))

export function signRelease(platform: WorkPlatform, release: WorkRelease, privateKey: string | KeyObject): SignedRelease {
  const key = createPublicKey(privateKey)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 Enterprise signer')
  const publicKey = key.export({ type: 'spki', format: 'der' }).toString('base64')
  return { ...release, publicKey, signature: sign(null, signedText(platform, release), privateKey).toString('base64') }
}

/** The release, when one of the keys signed it for this system. */
export function signedRelease(platform: WorkPlatform, value: unknown, pins: readonly string[] = RELEASE_PINS): SignedRelease | null {
  const release = workRelease(value)
  const { signature, publicKey } = (value ?? {}) as Partial<SignedRelease>
  if (!release || typeof signature !== 'string' || typeof publicKey !== 'string' || publicKey.length !== 60 || signature.length !== 88) return null
  const der = Buffer.from(publicKey, 'base64')
  const bytes = Buffer.from(signature, 'base64')
  if (der.toString('base64') !== publicKey || bytes.toString('base64') !== signature || !pins.includes(fingerprint(der))) return null
  try {
    const key = createPublicKey({ key: der, format: 'der', type: 'spki' })
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, signedText(platform, release), key, bytes)) return null
    return { ...release, signature, publicKey }
  } catch {
    return null
  }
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
