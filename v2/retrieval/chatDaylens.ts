// Chat in a firm's Daylens: the firm's server asks the AI, so nobody needs a key or an AI of their own. The server is laid
// out like Anthropic's Messages API. Lookups run here, on this computer, and only what they return is sent.
import Anthropic from '@anthropic-ai/sdk'
import type { Outcome, Turn } from './chat.ts'

/** Sends one call to the firm's server and gives back its streamed answer. */
export type Post = (body: string, signal: AbortSignal) => Promise<Response>

// Far more rounds of lookups than an answer takes; one that never ends would only spend the cap.
const MOST_CALLS = 20

/** `post` signs each call in. The server chooses the model and its limits, so what is said of them here is not used. */
export async function askDaylens(post: Post, turn: Turn): Promise<Outcome> {
  // Each try is a new call with its own cost, so only the person tries again.
  const client = new Anthropic({ apiKey: 'none', authToken: null, baseURL: 'https://daylens.invalid', maxRetries: 0, fetch: (_, init) => post(String(init!.body), init!.signal!) })
  const tools = turn.tools.map(({ name, description, inputSchema }) => ({ name, description, input_schema: inputSchema as Anthropic.Tool.InputSchema }))
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: turn.message }]
  const usage = { model: turn.model, input: 0, output: 0 }
  let calls = 0
  turn.sending()
  try {
    while (calls < MOST_CALLS) {
      const stream = client.messages.stream({ model: turn.model, max_tokens: 1, system: turn.system, tools, messages }, { signal: turn.signal })
      stream.on('text', turn.onText)
      const said = await stream.finalMessage()
      calls++
      usage.model = said.model
      usage.input += said.usage.input_tokens + (said.usage.cache_creation_input_tokens ?? 0) + (said.usage.cache_read_input_tokens ?? 0)
      usage.output += said.usage.output_tokens
      if (said.stop_reason !== 'tool_use') {
        const text = said.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('')
        return said.stop_reason === 'end_turn' && text ? { state: 'answered', text, usage } : { state: 'failed' }
      }
      const asked = said.content.filter((b) => b.type === 'tool_use')
      const found = await Promise.all(asked.map(async (b) => ({ type: 'tool_result' as const, tool_use_id: b.id, content: await turn.lookup(b.name, b.input as Record<string, unknown>) })))
      // What it said goes back exactly as it came, thinking included, or the next call is refused.
      messages.push({ role: 'assistant', content: said.content }, { role: 'user', content: found })
    }
    return { state: 'failed' }
  } catch (err) {
    if (turn.signal.aborted) return { state: 'stopped' }
    const status = err instanceof Anthropic.APIError ? (err.status as number | undefined) : undefined
    // Turned away by the firm's server before anything went on to the AI.
    if (calls === 0 && status !== undefined && status < 500) turn.unsent()
    return refused(err, status)
  }
}

function refused(err: unknown, status: number | undefined): Outcome {
  const said = (err instanceof Anthropic.APIError ? err.error : undefined) as { error?: unknown; resets_ms?: unknown } | undefined
  if (err instanceof Anthropic.APIConnectionError) return { state: 'unreachable' }
  switch (status) {
    case 402:
      return { state: 'limit', resets_ms: typeof said?.resets_ms === 'number' ? said.resets_ms : null }
    case 401:
      return { state: 'signed_out' }
    case 403:
      return { state: said?.error === 'off' ? 'not_on' : 'signed_out' }
    case 404:
      return { state: 'not_on' }
    case 413:
      return { state: 'too_long' }
    case 503:
      return { state: 'busy' }
  }
  if (status !== undefined) return { state: 'failed' }
  // Partway through an answer: the AI said it is overloaded, or the words stopped coming.
  if (err instanceof Anthropic.APIError) return { state: /overloaded/.test(JSON.stringify(said)) ? 'busy' : 'failed' }
  return { state: err instanceof Anthropic.AnthropicError || err instanceof TypeError ? 'unreachable' : 'failed' }
}
