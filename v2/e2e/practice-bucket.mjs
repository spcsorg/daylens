// The firm's private bucket, on this computer only: keeps what publishEnterprise.ts puts in it and gives it back.
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

const folder = join(process.env.RUNNER_TEMP, 'practice-bucket')
mkdirSync(folder, { recursive: true })
createServer(async (request, response) => {
  const url = new URL(request.url, 'http://updates.localhost')
  const file = join(folder, basename(url.pathname) || 'none')
  console.log(new Date().toISOString(), request.method, url.pathname, request.headers.range ?? '')
  if (request.method === 'PUT') {
    await pipeline(request, createWriteStream(file))
    return response.writeHead(200).end()
  }
  if (!existsSync(file) || !statSync(file).isFile()) return response.writeHead(404).end()
  const { size } = statSync(file)
  const start = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0)
  response.writeHead(start ? 206 : 200, {
    'Content-Type': 'application/octet-stream', 'Content-Length': size - start, 'Accept-Ranges': 'bytes', ETag: '"' + size + '"',
    ...(start && { 'Content-Range': 'bytes ' + start + '-' + (size - 1) + '/' + size }),
  })
  await pipeline(createReadStream(file, { start }), response).catch(() => {})
}).listen(3271, '127.0.0.1')
