// Downloads an update a piece at a time: what arrived before the connection dropped is kept, and the next try asks only
// for the rest. The updater's own download starts again from nothing, which on slow internet may never finish.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

const STALL_MS = 60_000

export interface Resumable {
  url: string
  // Base64, as the release gives it.
  sha512: string
  // Where the finished file goes.
  to: string
  // Kept between tries, and after Daylens closes.
  folder: string
  fetch: typeof fetch
  onProgress?: (got: number, total: number | null) => void
  signal?: AbortSignal
  stallMs?: number
}

/** Resolves once the whole file is there and is the one the release names. Anything else leaves nothing at `to`. */
export async function resumeDownload(o: Resumable): Promise<void> {
  await mkdir(o.folder, { recursive: true })
  const name = createHash('sha256').update(o.sha512).digest('hex').slice(0, 24) + '.part'
  const part = path.join(o.folder, name)
  // Another version's beginning is no use to this one.
  for (const other of await readdir(o.folder)) if (other.endsWith('.part') && other !== name) await rm(path.join(o.folder, other), { force: true })
  let got = await stat(part).then((s) => s.size, () => 0)

  const stall = new AbortController()
  const timer = setTimeout(() => stall.abort(new Error('update download stalled')), o.stallMs ?? STALL_MS)
  try {
    const signal = AbortSignal.any([stall.signal, ...(o.signal ? [o.signal] : [])])
    const response = await o.fetch(o.url, { signal, headers: got ? { Range: `bytes=${got}-` } : {} })
    // 416: everything had already arrived.
    if (response.status !== 416) {
      if (!response.ok || !response.body) throw new Error(`update download answered ${response.status}`)
      const [, from, whole] = (response.status === 206 && /^bytes (\d+)-\d+\/(\d+)$/.exec(response.headers.get('content-range') ?? '')) || []
      const goesOn = Number(from) === got
      if (response.status === 206 && !goesOn) throw new Error('update download answered with another part')
      if (!goesOn) got = 0
      const total = Number(whole ?? response.headers.get('content-length')) || null
      const out = await open(part, goesOn ? 'a' : 'w', 0o600)
      try {
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          await out.writeFile(chunk)
          got += chunk.length
          timer.refresh()
          o.onProgress?.(got, total)
        }
      } finally {
        await out.close()
      }
      if (total && got < total) throw new Error('update download ended early')
    }
  } finally {
    clearTimeout(timer)
  }
  const hash = createHash('sha512')
  await pipeline(createReadStream(part), hash)
  if (hash.digest('base64') !== o.sha512) {
    await rm(part, { force: true })
    throw new Error('update download is not the released file')
  }
  await rename(part, o.to)
}
