// One answer from the AI as Anthropic streams it, for tests that stand in for the firm's server.
type Block = { type: 'text'; text: string } | { type: 'thinking'; thinking: string; signature: string } | { type: 'tool_use'; id: string; name: string; input: object }

export function aiStream(blocks: Block[], stop = blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn'): string {
  const events: { type: string }[] = [{ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-test', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 85, output_tokens: 1 } } } as { type: string }]
  blocks.forEach((b, index) => {
    const [empty, deltas] = b.type === 'text'
      ? [{ type: 'text', text: '' }, b.text.match(/.{1,12}/gsu)!.map((text) => ({ type: 'text_delta', text }))]
      : b.type === 'thinking'
        ? [{ type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: b.thinking }, { type: 'signature_delta', signature: b.signature }]]
        : [{ type: 'tool_use', id: b.id, name: b.name, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(b.input) }]]
    events.push({ type: 'content_block_start', index, content_block: empty } as { type: string }, ...deltas.map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index } as { type: string })
  })
  events.push({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } } as { type: string }, { type: 'message_stop' })
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')
}
