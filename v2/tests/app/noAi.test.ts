import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { AiProvider, AiProviders } from '../../app/shared/ai.ts'
import { standIns } from '../support/standIns.ts'
import { tempDir } from '../support/tmp.ts'

standIns()
const folder = JSON.stringify(tempDir('daylens-no-ai-'))
const electron = `export const app = { isPackaged: false, getPath: () => ${folder} }
export const safeStorage = { isEncryptionAvailable: () => false }
export class MessageChannelMain {}`
registerHooks({ resolve: (name, context, next) => (name === 'electron' ? { url: `data:text/javascript,${encodeURIComponent(electron)}`, shortCircuit: true } : next(name, context)) })
Object.assign(process, { resourcesPath: folder })
const { ai, aiConnection, startAi } = await import('../../app/main/ipc/ai.ts')

test('Settings shows No AI as chosen exactly when Chat sends nothing', async () => {
  for (const choice of [undefined, 'none', 'claude'] as (AiProvider | undefined)[]) {
    const ready = Promise.withResolvers<void>()
    startAi(choice, ready.resolve)
    await ready.promise
    const r = await ai.ai_providers({} as never, { a: 'ai_providers' })
    assert.ok(r.ok)
    assert.equal((r.result as AiProviders).selected === 'none', aiConnection().message.off, `choice: ${choice}`)
  }
})
