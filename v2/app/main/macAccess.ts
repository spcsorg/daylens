import childProcess from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { app, clipboard } from 'electron'
import type { AllowStep } from '../shared/onboarding.ts'
import type { Capture } from './capture.ts'
import { HELPER_ID, PACKAGED_HELPER, paths } from './paths.ts'
import { PermissionGuide, type GuideFrame } from './permissionGuide.ts'
import { TEST_BUILD } from './testEnv.ts'

const run = (file: string, args: string[]) => new Promise<string | null>((resolve) => childProcess.execFile(file, args, { encoding: 'utf8', timeout: 5000 }, (err, out) => resolve(err ? null : out.trim())))

// A second press while the first is at work shares it: another reset would take out what macOS has just listed.
let readying: Promise<AllowStep | null> | undefined

/**
 * Readies System Settings › Accessibility for Daylens, and says what is left to do there; null when access is already given.
 * macOS keeps an entry left by a build signed differently: on in the list, while the recorder is refused.
 */
export const readyAccess = (capture: Capture) => (readying ??= ready(capture).finally(() => (readying = undefined)))

async function ready(capture: Capture): Promise<AllowStep | null> {
  if (Number.parseInt(process.getSystemVersion()) >= 27) {
    clipboard.writeText(paths.helperDrag)
    return 'add'
  }
  // The same recorder writes the import. Restarting it now would interrupt the copy.
  if (capture.importingHistory) return 'switch'
  let removed = true
  // A test build or a run from source has the installed Daylens's ID, and would take its access away.
  if (app.isPackaged && !TEST_BUILD && capture.helper.accessibility === 'denied') {
    // What the running recorder last said can be out of date, and access just given must not be removed.
    const access = await run(PACKAGED_HELPER, ['--check-access'])
    if (capture.importingHistory) return access === 'granted' ? null : 'switch'
    if (access === 'denied') removed = (await run('/usr/bin/tccutil', ['reset', 'Accessibility', HELPER_ID])) !== null
    // macOS lists a recorder, switched off, when it starts.
    if (capture.importingHistory) return 'switch'
    capture.restart()
    if (access === 'granted') return null
    await once(capture, 'helper', { signal: AbortSignal.timeout(3000) }).catch(() => {})
  }
  if (removed) return 'switch'
  clipboard.writeText(paths.helperDrag)
  return 'replace'
}

let guide: (() => void) | undefined

export function closeGuide() {
  guide?.()
}

export function showGuide(capture: Capture, mode: AllowStep) {
  const access = capture.helper.accessibility
  if (!app.isPackaged || TEST_BUILD || guide || access === 'granted' || access === 'not_applicable') return
  const child = childProcess.spawn(PACKAGED_HELPER, ['--access-guide'], { stdio: ['ignore', 'pipe', 'ignore'] })
  const panel = new PermissionGuide(mode, HELPER_ID !== 'com.daylens.desktop.capture', stop)
  let frame: GuideFrame | undefined
  function update() {
    if (guide !== stop) return
    if (capture.helper.accessibility === 'granted') return stop()
    if (frame) panel.update(frame, capture.importingHistory)
  }
  function stop() {
    if (guide !== stop) return
    guide = undefined
    capture.off('helper', update)
    capture.off('importing', update)
    panel.close()
    child.kill()
  }
  guide = stop
  capture.on('helper', update)
  capture.on('importing', update)
  child.once('error', stop)
  child.once('close', stop)
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      frame = JSON.parse(line)
      update()
    } catch {
      stop()
    }
  })
}
