// The interface's reader, an Electron utility process. It opens the database read-only, answers the screens over a
// MessagePort the main process hands it, and follows the change log so screens refresh when shared state changes.
import '../shared/childClock.ts'
import type Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { MessagePortMain } from 'electron'
import type { KeyCheckResult } from '../../engine/backends.ts'
import { DB_FILE } from '../../capture/store.ts'
import { openReadOnly, Reader as RetrievalReader } from '../../retrieval/reader.ts'
import { ChangeWatcher } from '../../storage/changes.ts'
import type { Query, ReaderEvent } from '../shared/types.ts'
import { answer, setKey } from './ask.ts'
import { apps } from './apps.ts'
import { assistants } from './assistants.ts'
import { Reader, type Handlers, type Sources } from './queries.ts'
import { recordKeyUsage } from './keyUsage.ts'
import { search } from './search.ts'
import { settings } from './settings.ts'
import { today } from './today.ts'

type Init = { type: 'init'; dataDir: string }
type Parent = Init | { type: 'activity' } | { type: 'port' } | { type: 'ai'; key: string | null } | { type: 'key_test_usage'; id: number; check: KeyCheckResult }

let reader: Reader | null = null
let finder: RetrievalReader | null = null
let db: Database.Database | null = null
let file: string | null = null
let watcher: ChangeWatcher | null = null
const ports = new Set<MessagePortMain>()
const waiting: (() => void)[] = []

function broadcast(e: ReaderEvent): void {
  for (const p of ports) p.postMessage(e)
}

const core: Handlers<Extract<Query, { q: 'day' | 'recorded_days' | 'recording' | 'app_path' | 'document' }>> = {
  day: ({ record }, q) => record.day(q.date),
  recorded_days: ({ record }, q) => record.recordedDays(q.month),
  recording: ({ record }) => record.recording(),
  app_path: ({ record }, q) => record.appPath(q.id),
  document: ({ record }, q) => record.document(q.app_id, q.title),
}

// Ask answers asynchronously, over the network, so it is not a handler here.
const handlers: Handlers<Exclude<Query, { q: 'ask' }>> = { ...core, ...today, ...apps, ...search, ...settings, ...assistants }

function ready(): Promise<void> {
  return reader ? Promise.resolve() : new Promise((resolve) => waiting.push(resolve))
}

// The capture service creates and migrates the database; until it has, try again, more slowly each time.
function open(dataDir: string, waitMs = 50): void {
  file = path.join(dataDir, DB_FILE)
  const retry = () => setTimeout(() => open(dataDir, Math.min(waitMs * 2, 2000)), waitMs)
  if (!existsSync(file)) return void retry()
  try {
    db = openReadOnly(file)
    db.pragma('query_only = ON')
  } catch {
    db = null
    return void retry()
  }
  reader = new Reader(db)
  finder = new RetrievalReader(db)
  watcher = new ChangeWatcher(
    db,
    dataDir,
    (c) => {
      reader!.invalidate()
      broadcast({ e: 'changed', kinds: [c.kind] })
    },
    'now',
    {
      onReset: () => {
        reader!.invalidate()
        broadcast({ e: 'changed', kinds: ['reset'] })
      },
    },
  )
  watcher.start()
  for (const w of waiting.splice(0)) w()
}

function attach(port: MessagePortMain): void {
  ports.add(port)
  port.on('message', async ({ data }: { data: { id: number; query: Query } }) => {
    await ready()
    if (data.query.q === 'ask') return void answer(file!, finder!, port, data.id, data.query)
    const t0 = performance.now()
    try {
      const run = handlers[data.query.q] as (src: Sources, q: Query) => unknown
      const result = reader!.read(() => run({ record: reader!, finder: finder! }, data.query))
      port.postMessage({ id: data.id, ok: true, result, ms: performance.now() - t0 })
    } catch (err) {
      port.postMessage({ id: data.id, ok: false, error: err instanceof Error ? err.message : 'failed' })
    }
  })
  port.on('close', () => ports.delete(port))
  port.start()
}

process.parentPort.on('message', async (e: { data: Parent; ports: MessagePortMain[] }) => {
  const msg = e.data
  if (msg.type === 'init') open(msg.dataDir)
  else if (msg.type === 'activity') broadcast({ e: 'activity' })
  else if (msg.type === 'port') for (const p of e.ports) attach(p)
  else if (msg.type === 'ai') setKey(msg.key)
  else if (msg.type === 'key_test_usage') {
    await ready()
    try {
      recordKeyUsage(file!, msg.check)
      process.parentPort.postMessage({ type: msg.type, id: msg.id, ok: true })
    } catch {
      process.parentPort.postMessage({ type: msg.type, id: msg.id, ok: false })
    }
  }
})

process.on('exit', () => {
  watcher?.stop()
  db?.close()
})
