// The interface's reader, an Electron utility process. It opens the database read-only, answers the screens over a
// MessagePort the main process hands it, and follows the change log so screens refresh when shared state changes.
import '../shared/childClock.ts'
import type Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { MessagePortMain } from 'electron'
import { DB_FILE } from '../../capture/store.ts'
import type { Post } from '../../retrieval/chatDaylens.ts'
import { stopClis } from '../../retrieval/cliProcess.ts'
import { openReadOnly, Reader as RetrievalReader } from '../../retrieval/reader.ts'
import { ChangeWatcher } from '../../storage/changes.ts'
import { SyncQueue } from '../main/syncQueue.ts'
import { productEvents, type Project } from '../shared/productEvents.ts'
import type { ChatQuery, Cli } from '../shared/chat.ts'
import type { Hosted } from '../shared/firm.ts'
import { askOver } from '../shared/chatPort.ts'
import type { FirmQuery, FirmResults } from '../shared/firm.ts'
import type { Query, ReaderEvent } from '../shared/types.ts'
import { agents, shipped } from './agents.ts'
import { answer, openLog, setModel } from './ask.ts'
import { apps } from './apps.ts'
import { assistants } from './assistants.ts'
import { ChatHost, isChat } from './chat.ts'
import { Reader, type Handlers, type Sources } from './queries.ts'
import { search } from './search.ts'
import { sessions } from './sessions.ts'
import { settings } from './settings.ts'
import { ReaderSync, type SyncRequest } from './sync.ts'
import { today } from './today.ts'

// A firm's Daylens comes with a port to its server, for Chat, and the AI the firm picked, if any.
type Init = { type: 'init'; dataDir: string; analytics?: Project; firmAi?: Cli; hosted: Hosted }
type Parent = Init | { type: 'firm_ai'; ai?: Cli; hosted: Hosted } | { type: 'quit' } | { type: 'activity' } | { type: 'port' } | { type: 'ai'; revision: number; key: string | null; unread?: boolean; off: boolean; claude?: string } | SyncRequest

let track = productEvents('desktop')
let reader: Reader | null = null
let finder: RetrievalReader | null = null
let db: Database.Database | null = null
let file: string | null = null
let watcher: ChangeWatcher | null = null
let queue: SyncQueue | null = null
let sync: ReaderSync | null = null
let chat: ChatHost | null = null
let firm: Post | null = null
let firmAi: Cli | null = null
let hosted: Hosted = null
let aiOff = false
let sending = Promise.resolve()
const ports = new Set<MessagePortMain>()
const waiting: (() => void)[] = []

function broadcast(e: ReaderEvent): void {
  for (const p of ports) p.postMessage(e)
}

const core: Handlers<Extract<Query, { q: 'day' | 'recorded_days' | 'recording' | 'title_apps' | 'quiet_browsers' | 'app_path' | 'site_icon' | 'document' }>> = {
  day: ({ record }, q) => record.day(q.date),
  recorded_days: ({ record }, q) => record.recordedDays(q.month),
  recording: ({ record }) => record.recording(),
  title_apps: ({ record }) => record.titleApps(),
  quiet_browsers: ({ record }) => record.quietBrowsers(),
  app_path: ({ record }, q) => record.appPath(q.id),
  site_icon: ({ record }, q) => record.siteIcon(q.site),
  document: ({ record }, q) => record.document(q.app_id, q.title),
}

// Ask and Chat answer over the network and shipped runs git, all asynchronously, so none is a handler here.
const handlers: Handlers<Exclude<Query, { q: 'ask' | 'shipped' } | ChatQuery | FirmQuery>> = { ...core, ...today, ...sessions, ...apps, ...agents, ...search, ...settings, ...assistants }

/** What of this member's time goes to the firm. */
function toFirm(): ReaderSync {
  queue ??= new SyncQueue(path.join(path.dirname(file!), 'sync.sqlite'))
  return (sync ??= new ReaderSync(reader!, queue, () => broadcast({ e: 'changed', kinds: ['firm'] })))
}

const isFirm = (q: Query): q is FirmQuery => q.q.startsWith('firm_')

function firmAnswer(q: FirmQuery): FirmResults[FirmQuery['q']] {
  const own = toFirm()
  if (q.q === 'firm_review') {
    const saved = reader!.read(() => own.review(q))
    if (saved) broadcast({ e: 'changed', kinds: ['firm'] })
    return saved
  }
  if (q.q === 'firm_days') return reader!.read(() => own.days(q.start))
  if (q.q === 'firm_shares') return reader!.read(() => own.shares(q.spans.map((x) => ({ startMs: x.start_ms, endMs: x.end_ms })))?.map((x, i) => ({ ...x, start_ms: q.spans[i]!.start_ms })) ?? null)
  if (q.q === 'firm_share') return reader!.read(() => own.share(q.start_ms, q.end_ms))
  if (q.q === 'firm_items') return reader!.read(() => own.items({ startMs: q.start_ms, endMs: q.end_ms }, q.items))
  if (q.q === 'firm_keep') own.keep(q.start_ms, q.end_ms, q.on)
  else if (q.q === 'firm_keep_item') own.keepItem({ startMs: q.start_ms, endMs: q.end_ms }, q.keys, q.on)
  const before = q.q === 'firm_release' ? own.release(q.date, q.until) : null
  broadcast({ e: 'changed', kinds: ['firm'] })
  return before
}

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
    openLog(file)
    finder = new RetrievalReader(db)
    chat = new ChatHost(finder, file, () => aiOff, broadcast, firm && { post: firm, ai: firmAi, hosted })
  } catch {
    db?.close()
    db = null
    return void retry()
  }
  reader = new Reader(db)
  watcher = new ChangeWatcher(
    db,
    dataDir,
    (c) => {
      reader!.invalidate()
      sync?.changed(c)
      broadcast({ e: 'changed', kinds: [c.kind] })
    },
    'now',
    {
      onReset: () => {
        reader!.invalidate()
        sync?.changed()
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
    if (data.query.q === 'ask') return void answer(finder!, port, data.id, data.query, track, broadcast)
    if (firm && (data.query.q === 'chat_ask' || data.query.q === 'chat_retry')) void track('ask_requested')
    const later = data.query.q === 'shipped' ? shipped({ record: reader!, finder: finder! }) : isChat(data.query) ? chat!.handle(data.query) : null
    if (later)
      return void later.then(
        (result) => port.postMessage({ id: data.id, ok: true, result }),
        (err: unknown) => port.postMessage({ id: data.id, ok: false, error: err instanceof Error ? err.message : 'failed' }),
      )
    const t0 = performance.now()
    try {
      if (isFirm(data.query) && !firm) throw new Error('denied')
      const run = handlers[data.query.q as keyof typeof handlers] as (src: Sources, q: Query) => unknown
      const result = isFirm(data.query) ? firmAnswer(data.query) : reader!.read(() => run({ record: reader!, finder: finder! }, data.query))
      port.postMessage({ id: data.id, ok: true, result, ms: performance.now() - t0 })
    } catch (err) {
      port.postMessage({ id: data.id, ok: false, error: err instanceof Error ? err.message : 'failed' })
    }
  })
  port.on('close', () => ports.delete(port))
  port.start()
}

process.parentPort.on('message', (e: { data: Parent; ports: MessagePortMain[] }) => {
  const msg = e.data
  if (msg.type === 'init') {
    track = productEvents('desktop', msg.analytics)
    if (e.ports[0]) firm = askOver(e.ports[0])
    firmAi = msg.firmAi ?? null
    hosted = msg.hosted
    open(msg.dataDir)
  } else if (msg.type === 'firm_ai') {
    firmAi = msg.ai ?? null
    hosted = msg.hosted
    chat?.follow(firmAi, hosted)
    broadcast({ e: 'chat_ai' })
  } else if (msg.type === 'quit') void stopClis().then(() => process.exit())
  else if (msg.type === 'activity') broadcast({ e: 'activity' })
  else if (msg.type === 'port') for (const p of e.ports) attach(p)
  else if (msg.type === 'ai') {
    // A firm's Chat has its own AI, whatever writes the hours here.
    aiOff = msg.off && !firm
    if (aiOff) chat?.turnedOff()
    setModel(msg.revision, msg.key, msg.claude, e.ports[0], msg.unread)
  }
  else if (msg.type === 'sync' || msg.type === 'sync-ack' || msg.type === 'sync-reject') {
    // Only the main process requests sync, after it has selected the verified member's folder.
    sending = sending.then(async () => {
      await ready()
      if (!sync && msg.type !== 'sync') throw new Error('sync_not_started')
      process.parentPort.postMessage(await toFirm().batch(msg, () => watcher!.catchUp()))
    }).catch(() => process.parentPort.postMessage({ type: 'sync-error' }))
  }
})

process.on('exit', () => {
  chat?.close()
  watcher?.stop()
  queue?.close()
  db?.close()
})
