// Installed copies on Windows update only from the newest release on GitHub, so each release has to hold the installer
// and the latest.yml made with it, under a tag that is its version.
// Usage: node app/package/checkUpdateFiles.ts <tag> <folder the release's files were downloaded to>
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { parseUpdateInfo, resolveFiles } from 'electron-updater/out/providers/Provider.js'

export async function updateProblems(tag: string, dir: string): Promise<string[]> {
  const file = path.join(dir, 'latest.yml')
  if (!existsSync(file)) return ['there is no latest.yml, so no Windows copy can update']
  const url = pathToFileURL(file)
  let update, files
  try {
    update = parseUpdateInfo(readFileSync(file, 'utf8'), 'latest.yml', url)
    files = resolveFiles(update, url)
  } catch {
    return ['latest.yml is invalid or missing file details']
  }
  const problems = tag === `v${update.version}` ? [] : [`the tag is ${tag}, not v${update.version}`]
  // The Windows app is always x64. The updater's findFile would prefer the checking machine's architecture.
  const installers = files.filter(({ url }) => url.pathname.toLowerCase().endsWith('.exe'))
  const selected = installers.find(({ info }) => info.url.includes('x64')) ?? installers[0]
  if (!selected) return [...problems, 'latest.yml has no Windows installer']
  const name = selected.info.url.replace(/ /g, '-')
  if (!/^[\w.-]+\.exe$/i.test(name)) return [...problems, 'latest.yml must name an installer in the release']
  const installer = path.join(dir, name)
  if (!existsSync(installer)) return [...problems, `latest.yml names ${name}, which isn’t there`]
  const hash = createHash('sha512')
  await pipeline(createReadStream(installer), hash)
  if (hash.digest('base64') !== selected.info.sha512) problems.push(`${name} isn’t the one latest.yml was made for`)
  return problems
}

if (import.meta.main) {
  const [tag, dir] = process.argv.slice(2)
  const problems = await updateProblems(tag!, dir!)
  process.stdout.write(problems.length ? `${tag} can’t update Windows:\n${problems.map((p) => `  ${p}\n`).join('')}` : `${tag}: Windows copies can update to it\n`)
  process.exit(problems.length ? 1 : 0)
}
