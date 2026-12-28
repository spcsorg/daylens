// Signs a tested Daylens Enterprise so personal Daylens will install it. Run on the release machine only; the private key
// stays there, outside this repository, CI and Drive.
// Usage: node app/package/signEnterprise.ts --new-key <key.pem>
//        node app/package/signEnterprise.ts <Daylens-Enterprise-…-win-x64.exe or -mac.zip> <key.pem>
// The first writes a new private key and prints the public half for app/shared/enterpriseRelease.ts. The second writes
// <file>.release.json, which publishEnterprise.ts uploads with the file.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { RELEASE_KEYS, signRelease } from '../shared/enterpriseRelease.ts'
import { workRelease } from '../shared/workRelease.ts'

const [first = '', second = ''] = process.argv.slice(2)
const publicHalf = (pem: string) => createPublicKey(createPrivateKey(pem)).export({ type: 'spki', format: 'der' }).toString('base64')

if (first === '--new-key') {
  if (!second) throw new Error('name the file for the private key')
  const { privateKey } = generateKeyPairSync('ed25519')
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  // Never over an existing key.
  writeFileSync(second, pem, { flag: 'wx', mode: 0o600 })
  process.stdout.write(`private key: ${second}\npublic key: ${publicHalf(pem)}\n`)
} else {
  const [, version, kind] = /^Daylens-Enterprise-(?:pilot|local)-(.+)-(win-x64\.exe|mac\.zip)$/.exec(path.basename(first)) ?? []
  if (!version || !second) throw new Error('name the Enterprise installer or Mac ZIP, then the private key')
  const bytes = readFileSync(first)
  const release = workRelease({ version, sha512: createHash('sha512').update(bytes).digest('base64'), size: bytes.length })
  if (!release) throw new Error(`${version} is not a version`)
  const pem = readFileSync(second, 'utf8')
  if (!RELEASE_KEYS.includes(publicHalf(pem))) throw new Error('this key’s public half is not in app/shared/enterpriseRelease.ts, so no app would accept it')
  writeFileSync(`${first}.release.json`, JSON.stringify(signRelease(kind === 'mac.zip' ? 'darwin' : 'win32', release, pem)))
  process.stdout.write(`${first}.release.json\n`)
}
