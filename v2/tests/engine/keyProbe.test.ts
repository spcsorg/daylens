import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { checkKey } from '../../engine/backends.ts'
import { keyCheckFailure } from '../../app/shared/ai.ts'

async function endpoint(status = 200, message = '', type = 'invalid_request_error') {
  const requests: { method?: string; body: Record<string, unknown> }[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', c => { raw += c }).on('end', () => {
      requests.push({ method: req.method, body: raw ? JSON.parse(raw) : {} })
      res.setHeader('content-type', 'application/json')
      if (req.method === 'GET') return res.end(JSON.stringify({ data: [], has_more: false }))
      res.statusCode = status
      res.end(JSON.stringify(status === 200 ? { id: 'msg_test', type: 'message', role: 'assistant', content: [{ type: 'text', text: 'OK' }], model: 'claude-opus-5-5', stop_reason: 'max_tokens', stop_sequence: null, usage: { input_tokens: 8, output_tokens: 1 } } : { type: 'error', error: { type, message } }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { requests, url, close: () => new Promise<void>(resolve => server.close(() => resolve())) }
}

test('a key with no credit is rejected even when model listing accepts it', async () => {
  const api = await endpoint(400, 'Your credit balance is too low to access the Anthropic API.')
  try {
    const result = await checkKey({ apiKey: 'sk-invented', baseURL: api.url, timeoutMs: 1000 }, 'claude-opus-5-5')
    assert.match(keyCheckFailure(result.error) ?? '', /credit/i)
    assert.equal(api.requests.length, 1)
    assert.equal(api.requests[0]!.method, 'POST')
  } finally { await api.close() }
})

test('the probe uses the selected model, one output token, no activity and keeps the actual billed usage', async () => {
  const api = await endpoint()
  try {
    const result = await checkKey({ apiKey: 'sk-invented', baseURL: api.url, timeoutMs: 1000 }, 'claude-opus-5-5')
    assert.deepEqual(result, { error: null, model: 'claude-opus-5-5', usage: { input: 8, output: 1, cached_input: 0, cache_write: 0, reasoning: null } })
    assert.deepEqual(api.requests, [{ method: 'POST', body: { model: 'claude-opus-5-5', max_tokens: 1, messages: [{ role: 'user', content: 'Reply OK.' }] } }])
  } finally { await api.close() }
})

for (const [status, type, message, expected] of [
  [401, 'authentication_error', 'revoked sk-invented-secret', /invalid or revoked/],
  [429, 'rate_limit_error', 'too many requests sk-invented-secret', /rate limit.*Wait a moment/],
  [529, 'overloaded_error', 'overloaded sk-invented-secret', /busy right now/],
  [404, 'not_found_error', 'model is retired sk-invented-secret', /model is unavailable.*update/],
  [400, 'invalid_request_error', 'model has been deprecated sk-invented-secret', /model is unavailable.*update/],
  [500, 'api_error', 'internal error sk-invented-secret', /couldn’t check the key/],
] as const) {
  test(`key check explains ${status} ${type} without secrets or automatic retries`, async () => {
    const api = await endpoint(status, message, type)
    try {
      const result = await checkKey({ apiKey: 'sk-invented', baseURL: api.url, timeoutMs: 1000 }, 'claude-opus-5-5')
      const shown = keyCheckFailure(result.error)
      assert.match(shown ?? '', expected)
      assert.doesNotMatch(JSON.stringify(result), /sk-invented-secret/)
      assert.equal(api.requests.length, 1)
      assert.equal(result.usage, null)
    } finally { await api.close() }
  })
}
