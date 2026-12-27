// One temporary folder for a whole test run, so what a test leaves goes with it, even when the test fails or is killed.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

let folder: string

export function globalSetup(): void {
  // Short, because a Mac's own temp folder is 48 characters and a socket's path can't pass 103.
  folder = mkdtempSync(path.join(os.tmpdir(), 'dtest-'))
  // A run stopped halfway leaves its folder. Its name in here tells a clean-up that a test run made it.
  writeFileSync(path.join(folder, '.made-by-tests'), path.basename(folder))
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = folder
}

export function globalTeardown(): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
  } catch (err) {
    process.stderr.write(`test folder not removed: ${folder} (${(err as { code?: string }).code ?? 'failed'})\n`)
  }
}
