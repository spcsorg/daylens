// Key checks have no activity to log, but their actual provider usage still belongs in the local ledger.
import path from 'node:path'
import { ANTHROPIC_RATES, type KeyCheckResult } from '../../engine/backends.ts'
import { AssistantStore } from '../../retrieval/assistantStore.ts'
import { ChangeBus } from '../../storage/changes.ts'

export function recordKeyUsage(file: string, check: KeyCheckResult, now: () => number = Date.now): void {
  const { usage, model } = check
  if (!usage || !model) throw new Error('missing_key_test_usage')
  const rate = ANTHROPIC_RATES[model]
  if (!rate) throw new Error('unknown_key_test_price')
  const store = AssistantStore.open(file)
  try {
    new ChangeBus(store.db, path.dirname(file), now).commit('usage', { kind: 'key_test' }, () => {
      store.db.prepare('INSERT INTO usage_ledger (at_wall_ms, kind, provider, model, input_tokens, output_tokens, cost_micro_usd, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(now(), 'key_test', 'anthropic', model, usage.input, usage.output, Math.round(usage.input * rate.input + usage.output * rate.output), null)
    })
  } finally { store.close() }
}
