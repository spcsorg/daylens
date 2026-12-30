import childProcess from 'node:child_process'
import { once } from 'node:events'
import { app, clipboard } from 'electron'
import type { AllowStep } from '../shared/onboarding.ts'
import type { Capture } from './capture.ts'
import { HELPER_ID, PACKAGED_HELPER, paths } from './paths.ts'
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
  let removed = true
  // A test build or a run from source has the installed Daylens's ID, and would take its access away.
  if (app.isPackaged && !TEST_BUILD && capture.helper.accessibility === 'denied') {
    // What the running recorder last said can be out of date, and access just given must not be removed.
    const access = await run(PACKAGED_HELPER, ['--check-access'])
    if (access === 'denied') removed = (await run('/usr/bin/tccutil', ['reset', 'Accessibility', HELPER_ID])) !== null
    // macOS lists a recorder, switched off, when it starts.
    capture.restart()
    if (access === 'granted') return null
    await once(capture, 'helper', { signal: AbortSignal.timeout(3000) }).catch(() => {})
  }
  if (removed) return 'switch'
  clipboard.writeText(paths.helperDrag)
  return 'replace'
}

let guide: childProcess.ChildProcess | undefined

export function closeGuide() {
  guide?.kill()
  guide = undefined
}

export function showGuide(capture: Capture) {
  if (!app.isPackaged || TEST_BUILD || guide || capture.helper.accessibility === 'granted') return
  const child = childProcess.spawn(PACKAGED_HELPER, ['--access-guide'], { stdio: 'ignore' })
  guide = child
  const changed = () => {
    if (guide === child && capture.helper.accessibility === 'granted') closeGuide()
  }
  capture.on('helper', changed)
  child.once('error', () => console.warn('Could not open the window title guide'))
  child.once('close', () => {
    capture.off('helper', changed)
    if (guide === child) guide = undefined
  })
}
