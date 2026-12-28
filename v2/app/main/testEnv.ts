// main.ts's first import, so it runs before anything reads the environment or the time. A release build drops the
// variables that point Daylens at another record, another helper or another time; a test build and a run from source
// keep them, and DAYLENS_TEST_NOW becomes the one offset every process's clock moves by (shared/clock.ts).
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { OFFSET_ENV, shiftClock } from '../shared/clock.ts'
import { openPersonalTest } from './personalTest.ts'
import { windowAt } from './windowAt.ts'

// app:package --test marks the package.json it builds.
const built = app.isPackaged ? (JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')) as { daylensTestBuild?: unknown; daylensPersonalTest?: unknown }) : {}
export const TEST_BUILD = built.daylensTestBuild === true
export const PERSONAL_TEST = TEST_BUILD && built.daylensPersonalTest === true
if (PERSONAL_TEST) openPersonalTest()

if (app.isPackaged && !TEST_BUILD) for (const k of ['DAYLENS_TEST_NOW', 'DAYLENS_V2_DATA_DIR', 'DAYLENS_SHELL_DIR', 'DAYLENS_HELPER', 'DAYLENS_HELPER_ARGS', 'DAYLENS_WINDOW_AT']) delete process.env[k]

// A window placed somewhere unreadable would open nowhere with capture already running, so a bad value stops here.
try {
  windowAt(process.env.DAYLENS_WINDOW_AT)
} catch {
  process.stderr.write('DAYLENS_WINDOW_AT is not "x,y" or "hidden"\n')
  process.exit(64)
}

const testNow = process.env.DAYLENS_TEST_NOW === undefined ? null : Date.parse(process.env.DAYLENS_TEST_NOW)
if (testNow !== null && !Number.isFinite(testNow)) {
  process.stderr.write('DAYLENS_TEST_NOW is not a time\n')
  process.exit(64)
}
// Captures stamped with a made-up time can't be told apart from real ones afterwards, so they never reach a real record.
if (testNow !== null && (!process.env.DAYLENS_V2_DATA_DIR || !process.env.DAYLENS_SHELL_DIR)) {
  process.stderr.write('DAYLENS_TEST_NOW needs DAYLENS_V2_DATA_DIR and DAYLENS_SHELL_DIR\n')
  process.exit(64)
}
export const testOffsetMs = testNow === null ? 0 : testNow - Date.now()
if (testOffsetMs) process.env[OFFSET_ENV] = String(testOffsetMs)
else delete process.env[OFFSET_ENV]
shiftClock(testOffsetMs)
