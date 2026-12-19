// Ask through the Anthropic API on the person's own key: one streamed call, no tools, structured output. The record is
// the request body; the key is sent only to the API.
import { ANTHROPIC_RATES, anthropicClient, type ApiOptions, type ApiRequest, type CallResult } from '../engine/backends.ts'
import { ModelError, type AskModel } from './ask.ts'

// Ask answers while the person waits, and the answer has to read the way a person would tell it: Opus 5.5 at low effort
// passes Ask's evaluation where Sonnet 5.5 doesn't, about a second slower to its first sentence (docs/engine.md, Choosing
// the models).
export const ASK_MODEL = 'claude-opus-5-5'
export const ASK_EFFORT = 'low'

export function anthropicApi(model: string, opts: ApiOptions): AskModel {
  return askModel('Claude', 'anthropic', model, anthropicClient(model, opts))
}

export function askModel(name: string, provider: string, model: string, call: (req: ApiRequest) => Promise<CallResult>): AskModel {
  const rate = provider === 'anthropic' ? ANTHROPIC_RATES[model] : null
  return {
    name,
    provider,
    async run(req, onText) {
      const r = await call({ system: req.system, message: req.prompt, schema: req.schema, onText, beforeSend: req.beforeSend, unsent: req.unsent })
      // A refused, cut-off or malformed answer was still billed.
      const billed = r.usage && {
        model: r.model ?? model,
        input_tokens: r.usage.input,
        output_tokens: r.usage.output,
        cost_micro_usd: rate ? Math.round(r.usage.input * rate.input + r.usage.output * rate.output) : 0,
      }
      if (r.error !== null || r.text === null) throw new ModelError(r.error ?? 'no answer', billed)
      let output: unknown
      try {
        output = JSON.parse(r.text)
      } catch {
        throw new ModelError('the answer was not the JSON asked for', billed)
      }
      return { output, ...billed ?? { model: r.model ?? model, input_tokens: 0, output_tokens: 0, cost_micro_usd: 0 } }
    },
  }
}
