// electron-builder's StdUtils (1.14) frees memory that isn't its own when the installer closes, which now and then crashes
// it after Daylens is installed (electron-builder #10721). Its own plug-ins are used with StdUtils 1.16 in that one's
// place: a second plug-in folder beside them is no good, since NSIS takes whichever it is told of last.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getNsisPluginsPath } from 'app-builder-lib/out/toolsets/windows.js'

export async function installerPlugins(resources: string): Promise<void> {
  const url = 'https://github.com/lordmulder/stdutils/releases/download/1.16/StdUtils.2026-12-14.zip'
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  const zip = Buffer.from(await res.arrayBuffer())
  if (createHash('sha256').update(zip).digest('hex') !== 'a04fe70cacab5b96b3d15a30b0c885565d961a04aae488fcbc8230b9ae553b64') throw new Error(`${url} is not the file it was`)
  rmSync(resources, { recursive: true, force: true })
  cpSync(await getNsisPluginsPath(undefined), path.join(resources, 'plugins'), { recursive: true })
  writeFileSync(path.join(resources, 'StdUtils.zip'), zip)
  execFileSync(path.join(process.env.SystemRoot!, 'System32', 'tar.exe'), ['-xf', path.join(resources, 'StdUtils.zip'), '-C', path.join(resources, 'plugins', 'x86-unicode'), '--strip-components', '2', 'Plugins/Unicode/StdUtils.dll'], { stdio: 'inherit' })
  process.env.ELECTRON_BUILDER_NSIS_RESOURCES_DIR = resources
}
