// Installed copies on Windows update only from the newest release on GitHub, so each release has to hold the installer
// and the latest.yml made with it, under a tag that is its version.
// Usage: node app/package/checkUpdateFiles.ts <tag> <folder the release's files were downloaded to>
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

export async function updateProblems(tag: string, dir: string): Promise<string[]> {
  const file = path.join(dir, 'latest.yml')
  if (!existsSync(file)) return ['there is no latest.yml, so no Windows copy can update']
  const yml = readFileSync(file, 'utf8')
  const [version, name, sha512] = ['version', 'path', 'sha512'].map((key) => new RegExp(`^${key}: (.+)$`, 'm').exec(yml)?.[1])
  const problems = tag === `v${version}` ? [] : [`the tag is ${tag}, not v${version}`]
  const installer = path.join(dir, name!)
  if (!existsSync(installer)) return [...problems, `latest.yml names ${name}, which isn’t there`]
  const hash = createHash('sha512')
  await pipeline(createReadStream(installer), hash)
  if (hash.digest('base64') !== sha512) problems.push(`${name} isn’t the one latest.yml was made for`)
  return problems
}

if (import.meta.main) {
  const [tag, dir] = process.argv.slice(2)
  const problems = await updateProblems(tag!, dir!)
  process.stdout.write(problems.length ? `${tag} can’t update Windows:\n${problems.map((p) => `  ${p}\n`).join('')}` : `${tag}: Windows copies can update to it\n`)
  process.exit(problems.length ? 1 : 0)
}
