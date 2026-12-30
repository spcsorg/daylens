// Gets Daylens Enterprise onto this computer from personal Daylens. Only a release one of our keys signed is taken, its
// bytes are checked again right before they are opened, and nothing here touches personal Daylens or its record, so a
// failure at any point leaves it recording as before.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readFileSync } from 'node:fs'
import { access, constants, mkdir, mkdtemp, open, readdir, rename, rm, statfs } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { atLeast, signedRelease, type SignedRelease } from '../shared/enterpriseRelease.ts'
import type { InstallFailure as Failure, InstallStep } from '../shared/types.ts'

export type InstallFailure = Failure | 'cancelled'
export type InstallResult = { app: string } | { failed: InstallFailure }

const TEMP = 'daylens-enterprise-'
const APP = 'Daylens Enterprise.app'
const EXE = 'Daylens Enterprise.exe'

class Failed extends Error {
  readonly why: InstallFailure
  constructor(why: InstallFailure, cause?: unknown) {
    super(why, { cause })
    this.why = why
  }
}

export interface InstallOptions {
  platform: 'darwin' | 'win32'
  source: string
  keys: readonly string[]
  floor: string
  /** Where Enterprise is looked for. On a Mac a new one goes in the first that can be written to. */
  folders: string[]
  /** The Mac code requirement, and whether Gatekeeper must accept the app too. */
  requirement: string
  notarized: boolean
  /** Tests only: the source and files may come over http from this computer. */
  loopback?: boolean
  fetch?: typeof fetch
  run?: (file: string, args: string[]) => Promise<unknown>
  temp?: string
  /** Bytes free where the download goes. */
  free?: (dir: string) => Promise<number>
  stallMs?: number
  log?: (line: string) => void
}

const execute = promisify(execFile)

async function sha512(file: string): Promise<string> {
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('base64')
}

export function createEnterpriseInstall(options: InstallOptions) {
  const { platform, source, keys, floor, folders, requirement, notarized, loopback = false, stallMs = 60_000, log = () => {} } = options
  const request = options.fetch ?? fetch
  const run = options.run ?? ((file: string, args: string[]) => execute(file, args, { timeout: 10 * 60_000, windowsHide: true }))
  const temp = options.temp ?? os.tmpdir()
  const free = options.free ?? (async (dir: string) => {
    const disk = await statfs(dir)
    return disk.bavail * disk.bsize
  })
  let running: Promise<InstallResult> | null = null
  let cancel: AbortController | null = null

  const installed = () => folders.map((folder) => path.join(folder, platform === 'darwin' ? APP : EXE)).find((app) => existsSync(app)) ?? null

  function versionOf(app: string): string | null {
    const resources = platform === 'darwin' ? path.join(app, 'Contents', 'Resources') : path.join(path.dirname(app), 'resources')
    try {
      const { version } = JSON.parse(readFileSync(path.join(resources, 'app.asar', 'package.json'), 'utf8')) as { version?: unknown }
      return typeof version === 'string' ? version : null
    } catch {
      return null
    }
  }

  async function checkSignature(app: string): Promise<void> {
    if (platform !== 'darwin') return
    try {
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', `-R=${requirement}`, app])
      if (notarized) await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', app])
    } catch (err) {
      throw new Failed('refused', err)
    }
  }

  function address(at: unknown): string {
    const url = new URL(String(at))
    if (url.protocol === 'https:' || (loopback && url.protocol === 'http:' && url.hostname === '127.0.0.1')) return url.href
    throw new Failed('refused')
  }

  /** What the dashboard says is current. It is sent nothing about the person or the computer but the system. */
  async function current(signal: AbortSignal): Promise<SignedRelease & { url: string }> {
    const from = address(source)
    let response: Response
    let body: unknown
    try {
      response = await request(`${from}?platform=${platform}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), redirect: 'error' })
      body = response.ok ? await response.json() : null
    } catch (err) {
      throw new Failed('offline', err)
    }
    if (!response.ok) throw new Failed('unavailable')
    const release = signedRelease(platform, body, keys)
    if (!release || !atLeast(release.version, floor)) throw new Failed('refused')
    return { ...release, url: address((body as { url?: unknown }).url) }
  }

  async function download(release: SignedRelease & { url: string }, file: string, signal: AbortSignal, onStep: (s: InstallStep) => void): Promise<void> {
    const stall = new AbortController()
    const timer = setTimeout(() => stall.abort(), stallMs)
    const hash = createHash('sha512')
    let got = 0
    let shown = -1
    try {
      const response = await request(release.url, { signal: AbortSignal.any([signal, stall.signal]) })
      if (!response.ok || !response.body) throw new Failed('unavailable')
      const out = await open(file, 'wx', 0o600)
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          got += chunk.length
          if (got > release.size) throw new Failed('refused')
          hash.update(chunk)
          await out.writeFile(chunk)
          timer.refresh()
          const percent = Math.floor((got / release.size) * 100)
          if (percent > shown) onStep({ step: 'download', percent: (shown = percent) })
        }
      } finally {
        await out.close()
      }
    } catch (err) {
      if (err instanceof Failed || (err as NodeJS.ErrnoException).code === 'ENOSPC') throw err
      throw new Failed('incomplete', err)
    } finally {
      clearTimeout(timer)
    }
    if (got < release.size) throw new Failed('incomplete')
    if (hash.digest('base64') !== release.sha512) throw new Failed('refused')
  }

  /** Checked again right before it is opened, in case the file changed since. */
  async function unchanged(release: SignedRelease, file: string): Promise<void> {
    if ((await sha512(file)) !== release.sha512) throw new Failed('refused')
  }

  async function installMac(release: SignedRelease, file: string, dir: string): Promise<string> {
    const unpacked = path.join(dir, 'unpacked')
    await unchanged(release, file)
    await run('/usr/bin/ditto', ['-x', '-k', file, unpacked])
    const app = path.join(unpacked, APP)
    if (!existsSync(app) || versionOf(app) !== release.version) throw new Failed('refused')
    await checkSignature(app)
    let folder: string | null = null
    for (const candidate of folders) {
      try {
        await mkdir(candidate, { recursive: true })
        await access(candidate, constants.W_OK)
        folder = candidate
        break
      } catch {
        // The next one.
      }
    }
    if (!folder) throw new Failed('failed')
    // Copied beside its place and renamed, so a half copy never carries the app's name.
    const incoming = path.join(folder, '.' + APP + '.incoming')
    const final = path.join(folder, APP)
    try {
      await rm(incoming, { recursive: true, force: true })
      await run('/usr/bin/ditto', [app, incoming])
      await checkSignature(incoming)
      if (existsSync(final)) throw new Failed('failed')
      await rename(incoming, final)
    } finally {
      await rm(incoming, { recursive: true, force: true })
    }
    return final
  }

  async function installWindows(release: SignedRelease, file: string): Promise<string> {
    await unchanged(release, file)
    await run(file, ['/S'])
    const app = installed()
    if (!app || versionOf(app) !== release.version) throw new Failed('failed')
    return app
  }

  // A run that was cut off leaves its folder behind.
  async function sweep(): Promise<void> {
    for (const name of await readdir(temp).catch(() => [] as string[]))
      if (name.startsWith(TEMP)) await rm(path.join(temp, name), { recursive: true, force: true }).catch(() => {})
  }

  async function install(signal: AbortSignal, onStep: (s: InstallStep) => void): Promise<string> {
    const found = installed()
    if (found) {
      const version = versionOf(found)
      if (version && atLeast(version, floor)) {
        await checkSignature(found)
        signal.throwIfAborted()
        return found
      }
      // Windows' installer updates an older one in place. On a Mac nothing is overwritten.
      if (platform === 'darwin') throw new Failed('outdated')
    }
    if (!keys.length) throw new Failed('unavailable')
    await sweep()
    const release = await current(signal)
    const dir = await mkdtemp(path.join(temp, TEMP))
    try {
      // Room for the download, the unpacked app and its copy.
      if ((await free(dir)) < release.size * 5) throw new Failed('space')
      const file = path.join(dir, platform === 'darwin' ? 'enterprise.zip' : 'enterprise-setup.exe')
      await download(release, file, signal, onStep)
      onStep({ step: 'check' })
      signal.throwIfAborted()
      // From here on it can't be cancelled.
      cancel = null
      onStep({ step: 'install' })
      return platform === 'darwin' ? await installMac(release, file, dir) : await installWindows(release, file)
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  return {
    installed,
    /** Installs Enterprise, or finds it installed. A second call while one runs gets the same answer. */
    install(onStep: (s: InstallStep) => void = () => {}): Promise<InstallResult> {
      return (running ??= (async (): Promise<InstallResult> => {
        const aborted = (cancel = new AbortController())
        try {
          return { app: await install(aborted.signal, onStep) }
        } catch (err) {
          const full = (err as NodeJS.ErrnoException).code === 'ENOSPC'
          const why = aborted.signal.aborted ? 'cancelled' : full ? 'space' : err instanceof Failed ? err.why : 'failed'
          log(`install enterprise: ${why} ${err instanceof Failed ? (err.cause ?? '') : err}`)
          return { failed: why }
        } finally {
          cancel = null
          running = null
        }
      })())
    },
    cancel(): void {
      cancel?.abort()
    },
  }
}
