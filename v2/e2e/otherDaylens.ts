// A stand-in for the other Daylens on the computer. Opened, it keeps what it was handed, says its window is there as the
// real one does, and ends.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { World } from '../app/tools/world.ts'
import type { Edition } from '../app/main/handOver.ts'

const NAMES = { personal: 'Daylens', enterprise: 'Daylens Enterprise' }

export const switchDir = (w: World) => path.join(w.root, 'switch')
const read = (w: World, name: string) => JSON.parse(readFileSync(path.join(switchDir(w), name), 'utf8'))

/** What the other was handed when it opened. */
export const handed = (w: World) => read(w, 'handed.json')

export function installOther(w: World, edition: Edition): void {
  const dir = switchDir(w)
  mkdirSync(dir, { recursive: true })
  w.env.DAYLENS_SWITCH_DIR = dir
  const app = path.join(dir, NAMES[edition])
  writeFileSync(path.join(dir, 'other.cjs'), `const fs = require('node:fs')
const file = ${JSON.stringify(path.join(dir, 'open.json'))}
const was = JSON.parse(fs.readFileSync(file, 'utf8'))
fs.writeFileSync(${JSON.stringify(path.join(dir, 'handed.json'))}, JSON.stringify(was))
fs.writeFileSync(file, JSON.stringify({ open: ${JSON.stringify(edition)}, pid: process.pid, at: Date.now(), recorded: ${JSON.stringify(edition)}, shown: true }))
`)
  writeFileSync(app, `#!/bin/sh\nexec "${process.execPath}" "${path.join(dir, 'other.cjs')}"\n`, { mode: 0o755 })
  writeFileSync(path.join(dir, `${edition}.json`), JSON.stringify({ path: app }))
}

/** The other hands back, as when the person switches from it. */
export function handBack(w: World, to: Edition, bounds: { x: number; y: number; width: number; height: number }): void {
  const { recorded } = read(w, 'open.json')
  writeFileSync(path.join(switchDir(w), 'open.json'), JSON.stringify({ open: to, pid: 0, at: Date.now(), recorded, bounds }))
}
