import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { basename } from 'node:path'

const file = process.argv[2]
createServer((request, response) => {
  if (request.url === '/' && request.method === 'GET') {
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    return response.end('<title>Practice download</title><a href="/setup">Download for Windows</a>')
  }
  if (request.url !== '/setup' || request.method !== 'GET') return response.writeHead(404).end()
  response.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="${basename(file)}"`,
    'Content-Length': statSync(file).size,
  })
  createReadStream(file).pipe(response)
}).listen(3259, '127.0.0.1')
