// Slow internet and a lost connection: an update carries on from what had arrived, and only the released file is kept.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'
import { resumeDownload } from '../../app/main/resumeDownload.ts'

const bytes = randomBytes(400_000)
const sha512 = createHash('sha512').update(bytes).digest('base64')
let dir: string
let asked: (string | undefined)[]
let answer: (req: IncomingMessage, res: ServerResponse) => void
const server = createServer((req, res) => {
  asked.push(req.headers.range)
  answer(req, res)
})
const whole = (from: number, res: ServerResponse) => res.writeHead(from ? 206 : 200, { 'content-length': bytes.length - from, ...(from && { 'content-range': `bytes ${from}-${bytes.length - 1}/${bytes.length}` }) })
const rangeOf = (req: IncomingMessage) => Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0)
const get = (over: Partial<Parameters<typeof resumeDownload>[0]> = {}) => resumeDownload({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, sha512, to: path.join(dir, 'update.exe'), folder: path.join(dir, 'parts'), fetch, ...over })
const kept = () => readdirSync(path.join(dir, 'parts'))

beforeEach(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'daylens-update-'))
  asked = []
  if (!server.listening) await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  server.unref()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

test('a connection lost twice costs nothing that had arrived', async () => {
  answer = (req, res) => {
    const from = rangeOf(req)
    whole(from, res)
    if (asked.length === 3) return void res.end(bytes.subarray(from))
    res.write(bytes.subarray(from, from + 150_000), () => setTimeout(() => res.destroy(), 30))
  }
  await assert.rejects(get())
  await assert.rejects(get())
  assert.equal(existsSync(path.join(dir, 'update.exe')), false)
  const seen: number[] = []
  await get({ onProgress: (got, total) => { seen.push(got); assert.equal(total, bytes.length) } })
  assert.deepEqual(asked, [undefined, 'bytes=150000-', 'bytes=300000-'])
  assert.ok(seen[0]! > 300_000)
  assert.deepEqual(readFileSync(path.join(dir, 'update.exe')), bytes)
  assert.deepEqual(kept(), [])
})

test('a connection that goes quiet is given up, and what arrived is kept', async () => {
  answer = (req, res) => {
    whole(0, res)
    res.write(bytes.subarray(0, 1000))
  }
  await assert.rejects(get({ stallMs: 80 }))
  assert.equal(kept().length, 1)
  server.closeAllConnections()
})

test('a server that starts again from the beginning is followed, and a file that isn’t the released one is refused', async () => {
  answer = (req, res) => {
    if (asked.length === 1) {
      whole(0, res)
      return void res.write(bytes.subarray(0, 5000), () => setTimeout(() => res.destroy(), 30))
    }
    res.writeHead(200, { 'content-length': bytes.length }).end(bytes)
  }
  await assert.rejects(get())
  await get()
  assert.deepEqual(readFileSync(path.join(dir, 'update.exe')), bytes)
  answer = (_req, res) => res.end('something else')
  await assert.rejects(get({ to: path.join(dir, 'other.exe') }), /not the released file/)
  assert.equal(existsSync(path.join(dir, 'other.exe')), false)
  assert.deepEqual(kept(), [])
})

test('a server that gives only some of the rest loses nothing', async () => {
  answer = (req, res) => {
    const from = rangeOf(req)
    if (asked.length === 1) return void whole(0, res).write(bytes.subarray(0, 100_000), () => setTimeout(() => res.destroy(), 30))
    const to = Math.min(bytes.length, from + 200_000)
    res.writeHead(206, { 'content-length': to - from, 'content-range': `bytes ${from}-${to - 1}/${bytes.length}` }).end(bytes.subarray(from, to))
  }
  await assert.rejects(get())
  await assert.rejects(get(), /ended early/)
  await get()
  assert.deepEqual(asked, [undefined, 'bytes=100000-', 'bytes=300000-'])
  assert.deepEqual(readFileSync(path.join(dir, 'update.exe')), bytes)
})

test('a file that had wholly arrived before Daylens closed is not asked for again', async () => {
  answer = (req, res) => {
    if (rangeOf(req)) return void res.writeHead(416).end()
    whole(0, res).end(bytes)
  }
  await assert.rejects(get({ to: path.join(dir, 'missing', 'update.exe') }))
  assert.equal(kept().length, 1)
  await get()
  assert.deepEqual(readFileSync(path.join(dir, 'update.exe')), bytes)
})
