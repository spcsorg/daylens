// Puts a tested Daylens Enterprise in the dashboard's private bucket and makes it the one people download and update to.
// Usage: node app/package/publishEnterprise.ts <Daylens-Enterprise-pilot-<version>-win-x64.exe or -mac.zip>
// Needs INSTALLER_BUCKET_ENDPOINT, INSTALLER_BUCKET, INSTALLER_BUCKET_REGION, INSTALLER_BUCKET_KEY_ID and
// INSTALLER_BUCKET_SECRET, with keys that may write. Publishing an older one again stops the newer: nobody new gets it,
// and whoever has it keeps it.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { bucketFrom, signedUrl } from '../shared/bucket.ts'
import { signedRelease } from '../shared/enterpriseRelease.ts'
import { appFile, releaseFile, workRelease } from '../shared/workRelease.ts'
import { newsFor } from './whatsNew.ts'

const file = process.argv[2] ?? ''
const [, version, kind] = /^Daylens-Enterprise-(?:pilot|local)-(.+)-(win-x64\.exe|mac\.zip)$/.exec(path.basename(file)) ?? []
const bucket = bucketFrom(process.env)
if (!version) throw new Error('name the Enterprise installer, or the Mac ZIP, to publish')
if (!bucket) throw new Error('the bucket settings are missing')
const platform = kind === 'mac.zip' ? 'darwin' : 'win32'

async function send(method: 'GET' | 'PUT', key: string, body?: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const response = await fetch(signedUrl(bucket!, method, key, { seconds: 3600 }), { method, body })
  if (!response.ok) throw new Error(`${method} ${key} answered ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

const sha512 = (bytes: Uint8Array) => createHash('sha512').update(bytes).digest('base64')
const bytes = new Uint8Array(readFileSync(file))
const notes = newsFor(version)
if (!notes.length) throw new Error(`app/whatsNew.json says nothing about ${version}`)
const release = workRelease({ version, sha512: sha512(bytes), size: bytes.length, notes })
if (!release) throw new Error(`${version} is not a version`)
// signEnterprise.ts writes this. Without it the release still updates installed copies, but personal Daylens won't install it.
const sidecar = `${file}.release.json`
const signed = existsSync(sidecar) ? signedRelease(platform, JSON.parse(readFileSync(sidecar, 'utf8'))) : null
if (existsSync(sidecar) && (!signed || signed.version !== release.version || signed.size !== release.size || signed.sha512 !== release.sha512))
  throw new Error(`${sidecar} does not sign this file with a key the apps know`)
await send('PUT', appFile(platform, version), bytes)
if (sha512(await send('GET', appFile(platform, version))) !== release.sha512) throw new Error('the bucket gave back a different file')
// Last, so nobody is offered a file that isn't there yet.
await send('PUT', releaseFile(platform), new TextEncoder().encode(JSON.stringify({ ...signed, ...release })))
process.stdout.write(`Daylens Enterprise ${version} for ${platform === 'darwin' ? 'Mac' : 'Windows'} is the one people get now, ${signed ? 'signed' : 'not signed, so personal Daylens can’t install it'}\nSHA-256 ${createHash('sha256').update(bytes).digest('hex')}\n`)
