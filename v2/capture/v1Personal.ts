import type Database from 'better-sqlite3'
import { constants, copyFileSync, lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Storage } from '../storage/index.ts'
import { mask } from '../retrieval/sessionLog.ts'
import { DEFAULT_EXCLUSIONS } from './defaults.ts'

type Row = Record<string, unknown>
type Note = {
  kind: string
  title: string
  body?: string
  at: number
  end?: number
  writtenAt?: number
  apps?: string[]
  generated?: boolean
  chat?: number
  redacted?: boolean
}

const text = (s: unknown) => (typeof s === 'string' ? s : '')
const lines = (...parts: unknown[]) => parts.filter(Boolean).join('\n')
const time = (n: unknown) => (typeof n === 'number' && Number.isSafeInteger(n) ? new Date(n).getTime() : NaN)
function json(s: unknown): unknown {
  try {
    return JSON.parse(text(s))
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}
function strings(s: unknown): string[] | undefined {
  const xs = s == null ? [] : json(s)
  if (Array.isArray(xs) && xs.every(x => typeof x === 'string' && x.trim())) return xs
}

function fact(value: unknown, state: { redacted: boolean }, depth = 0): string {
  if (depth > 64) {
    state.redacted = true
    return '[redacted]'
  }
  if (Array.isArray(value)) return value.map(v => fact(v, state, depth + 1)).join(', ')
  if (value && typeof value === 'object') {
    return Object.entries(value)
      .map(([k, v]) => {
        if (/password|secret|token|api.?key|credential|authorization/i.test(k)) {
          state.redacted = true
          return '[redacted]'
        }
        return k.replaceAll('_', ' ') + ': ' + fact(v, state, depth + 1)
      })
      .join('\n')
  }
  return String(value ?? '')
}

function period(key: string, at: number) {
  const date = key.match(/\b\d{4}-\d\d-\d\d\b/)?.[0]
  if (!date) return { at }
  const start = new Date(date + 'T00:00:00')
  if (start.getDate() !== Number(date.slice(-2))) return { at: NaN }
  const from = start.getTime()
  return { at: from, end: start.setDate(start.getDate() + (key.startsWith('week:') ? 7 : 1)), writtenAt: at >= from ? at : undefined }
}

function snapshotText(folder: string, staging: string, file: string, name: string) {
  if (file.includes('\0')) return null
  const dir = path.dirname(file)
  if (dir !== folder && !['artifacts', 'generated-reports'].some(child => dir === path.join(folder, child))) return null
  if (dir === folder && name !== 'config.json') return null
  const parent = lstatSync(dir, { throwIfNoEntry: false })
  if (!parent?.isDirectory() || path.resolve(file) !== file || path.basename(file).includes(':')) return null
  const before = lstatSync(file, { throwIfNoEntry: false })
  if (!before?.isFile() || before.nlink !== 1) return null
  const dest = path.join(staging, name)
  copyFileSync(file, dest, constants.COPYFILE_EXCL)
  const after = lstatSync(file)
  if (before.ino !== after.ino || before.ctimeMs !== after.ctimeMs || before.size !== lstatSync(dest).size || !lstatSync(dir).isDirectory())
    throw new Error('personal record changed')
  const bytes = readFileSync(dest)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch (error) {
    if (name !== 'config.json' && error instanceof TypeError) return null
    throw error
  }
}

export function importPersonal(
  src: Database.Database,
  storage: Storage,
  folder: string,
  staging: string,
  hidden: ReturnType<typeof import('./v1Hidden.ts').hiddenEvidence>,
) {
  const { db, rules } = storage
  if (storage.store.meta('v1_personal_imported')) return []
  const tables = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all() as string[])
  const counts = new Map<string, number>()
  const kept = new Map<string, number>()
  const redactions = new Map<string, number>()
  let invalidMetadata = 0
  function redacted(table: string) {
    redactions.set(table, (redactions.get(table) ?? 0) + 1)
  }
  function count(table: string) {
    if (!tables.has(table)) return 0
    if (!counts.has(table))
      counts.set(
        table,
        src
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get() as number,
      )
    return counts.get(table)!
  }
  function credit(table: string, n = 1) {
    kept.set(table, (kept.get(table) ?? 0) + n)
  }
  function rows(table: string, order = '') {
    return count(table) ? (src.prepare('SELECT * FROM ' + table + order).iterate() as Iterable<Row>) : []
  }

  const names = new Map<string, string>()
  const idsByName = new Map<string, string[]>()
  for (const row of src.prepare('SELECT DISTINCT bundle_id, app_name FROM app_sessions').iterate() as Iterable<Row>) {
    const id = text(row.bundle_id)
    const name = text(row.app_name)
    names.set(id, name)
    const key = name.trim().toLowerCase()
    if (!key) continue
    if (!idsByName.has(key)) idsByName.set(key, [])
    idsByName.get(key)!.push(id)
  }
  const banned = new Set<string>()
  const appLabels = new Set<string>()
  const vaultNames = new Set(DEFAULT_EXCLUSIONS.map(r => r.label.toLowerCase()))
  const ban = (value: string) => {
    const term = value.toLowerCase()
    if (term && !vaultNames.has(term)) banned.add(term)
  }
  for (const rule of storage.store.exclusions()) {
    ban(rule.value)
    if (rule.label) {
      ban(rule.label)
      appLabels.add(rule.label.toLowerCase())
    }
  }
  for (const [id, name] of names) {
    if (rules.privacy.excludes(id, id, null, name)) {
      ban(id)
      ban(name)
      if (name) appLabels.add(name.toLowerCase())
    }
  }
  const visible = (at: number, end: number, apps: string[], words: string, writtenAt?: number) => {
    if (!Number.isFinite(at) || !Number.isFinite(end) || end <= at) return false
    if (hidden.hidden(at, end, null, null, null)) return false
    if (!rules.accepts(at, null, null) || !rules.mayCover(null, null, at, end - 1, writtenAt)) return false
    for (const app of apps) {
      const key = app.trim().toLowerCase()
      if (hidden.hidden(at, end, app, names.get(app) || app, null, app) || idsByName.get(key)?.some(id => hidden.hidden(at, end, id, app, null))) return false
      if (appLabels.has(key) || rules.privacy.excludes(app, app, null, names.get(app)) || !rules.mayCover(app, null, at, end - 1, writtenAt)) return false
    }
    const lower = words.toLowerCase()
    for (const term of banned) if (term && lower.includes(term)) return false
    for (const p of rules.exclusionPeriods) {
      const term = p.rule.value.toLowerCase()
      if (p.from < end && p.to > at && ((!vaultNames.has(term) && lower.includes(term)) || apps.some(app => p.privacy.excludes(app, app, null, names.get(app)))))
        return false
    }
    for (const t of rules.tombstones) {
      if ((t.from_wall_ms ?? -Infinity) >= end || (t.to_wall_ms ?? Infinity) <= at) continue
      if ([t.site, t.app_id, names.get(t.app_id ?? '')].some(s => s && lower.includes(s.toLowerCase()))) return false
    }
    return true
  }
  const put = db.prepare('INSERT INTO previous_records(kind,title,body,start_ms,end_ms,generated,apps,chat_id) VALUES(?,?,?,?,?,?,?,?)')
  const total = db.prepare('SELECT (SELECT count(*) FROM previous_records) + (SELECT count(*) FROM chat_exchanges)').pluck()
  const before = total.get() as number
  let inserted = 0
  function save(table: string, note: Note) {
    const { kind, at, title, body = '', apps = [], generated = false } = note
    if (note.end != null && note.end < at) return false
    const end = Math.max(at + 1, note.end ?? at)
    if ((generated || table === 'timeline_blocks') && hidden.overlaps(at, end)) return false
    if (!(title || body) || !visible(at, end, apps, lines(title, body, apps.join('\n')), note.writtenAt)) return false
    const cleanTitle = mask(title)
    const cleanBody = mask(body)
    const cleanApps = apps.map(mask)
    if (note.redacted || cleanTitle !== title || cleanBody !== body || cleanApps.some((app, i) => app !== apps[i])) redacted(table)
    put.run(kind, cleanTitle, cleanBody, at, end, Number(generated), JSON.stringify(cleanApps), note.chat ?? null)
    credit(table)
    inserted++
    return true
  }

  let config: Row = {}
  try {
    config = JSON.parse((snapshotText(folder, staging, path.join(folder, 'config.json'), 'config.json') ?? '{}').replace(/^\uFEFF/, '')) ?? {}
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (storage.store.meta('v1_privacy_review') !== 'confirmed' ||
      !(error instanceof SyntaxError || code === 'ERR_ENCODING_INVALID_ENCODED_DATA' || code === 'EACCES' || code === 'EPERM')) throw error
  }
  const profile = lines(text(config.userName), Array.isArray(config.userGoals) && config.userGoals.map(text).join('\n'), text(config.openrouterModel))
  if (profile) {
    counts.set('profile', 1)
    save('profile', {
      kind: 'Profile',
      title: 'Name and preferences',
      body: profile,
      at: time(config.firstLaunchDate || lstatSync(path.join(folder, 'config.json')).mtime.getTime()),
    })
  }
  const focus = new Set<number>()
  for (const r of rows('focus_sessions')) {
    const apps = strings(r.planned_apps)
    if (!apps) continue
    const at = time(r.start_time)
    const body = lines(r.target_minutes ? String(r.target_minutes) + ' min' : '', apps.join(', '), text(r.reflection_note))
    if (save('focus_sessions', { kind: 'Focus', title: text(r.label) || 'Focus', body, apps, at, end: time(r.end_time ?? at) })) focus.add(Number(r.id))
  }
  for (const r of rows('category_overrides')) {
    const id = text(r.bundle_id)
    save('category_overrides', { kind: 'App category', title: names.get(id) || id, body: text(r.category), apps: [id], at: time(r.updated_at) })
  }

  const blocks = new Map<string, Row>()
  const edits = new Map<string, Row>()
  const members = new Map<string, Row[]>()
  for (const r of rows('block_label_overrides')) edits.set(text(r.block_id), r)
  for (const r of rows('timeline_blocks')) {
    if (r.invalidated_at == null && (edits.has(text(r.id)) || ['ai', 'user', 'memory'].includes(text(r.label_source)))) blocks.set(text(r.id), r)
  }
  for (const r of rows('timeline_block_members')) {
    const id = text(r.block_id)
    if (blocks.has(id)) {
      if (!members.has(id)) members.set(id, [])
      members.get(id)!.push(r)
    }
  }
  const app = src.prepare('SELECT bundle_id FROM app_sessions WHERE id=?').pluck()
  for (const [id, b] of blocks) {
    if (hidden.blocks.has(id)) continue
    const edit = edits.get(id)
    if (!edit && b.label_source === 'user' && tables.has('block_label_overrides')) continue
    const links = members.get(id) ?? []
    const apps: string[] = []
    let removed = false
    for (const m of links) {
      if (m.member_type === 'focus_session') {
        if (!focus.has(Number(m.member_id))) removed = true
      } else {
        const bundle = m.member_type === 'app_session' && app.get(String(m.member_id))
        if (typeof bundle === 'string') apps.push(bundle)
        else removed = true
      }
    }
    if (removed || (!links.length && tables.has('timeline_block_members'))) continue
    const generated = !edit && b.label_source !== 'user'
    if (
      save('timeline_blocks', {
        kind: generated ? 'Timeline' : 'Edit',
        title: text(edit ? edit.label : b.label_current),
        body: text(edit ? edit.narrative : b.narrative_current),
        at: time(b.start_time),
        end: time(b.end_time),
        apps,
        generated,
      })
    ) {
      if (edit) credit('block_label_overrides')
      credit('timeline_block_members', links.length)
    }
  }
  const entities = new Map<string, string>()
  for (const table of ['clients', 'projects']) {
    for (const r of rows(table)) {
      if (r.status === 'deleted') continue
      const client = r.client_id ? entities.get('clients:' + r.client_id) : ''
      if (r.client_id && !client) continue
      const name = text(r.name) || text(r.display_name)
      const title = [client, name].filter(Boolean).join(' / ')
      if (save(table, { kind: table === 'clients' ? 'Client' : 'Project', title, body: lines(text(r.code), text(r.color), text(r.status)), at: time(r.updated_at) }))
        entities.set(table + ':' + r.id, title)
    }
  }
  function assignment(r: Row) {
    return r.project_id ? entities.get('projects:' + r.project_id) : r.client_id ? entities.get('clients:' + r.client_id) : ''
  }
  for (const table of ['client_aliases', 'project_aliases', 'attribution_rules']) {
    for (const r of rows(table)) {
      if (r.status === 'deleted' || r.status === 'rejected') continue
      const title = assignment(r)
      if (!title) continue
      const rule = table === 'attribution_rules'
      save(table, {
        kind: rule ? 'Rule' : 'Alias',
        title,
        at: time(r.updated_at ?? r.created_at),
        apps: r.scope_bundle_id ? [text(r.scope_bundle_id)] : [],
        body: rule ? lines([r.signal_type, r.operator, r.pattern].join(' '), r.scope_bundle_id, r.status) : text(r.alias),
      })
    }
  }
  const workSites = new Map<string, Set<unknown>>()
  if (count('work_session_segments') && tables.has('activity_segments')) {
    const sites = src.prepare(
      'SELECT w.work_session_id, s.domain FROM work_session_segments w JOIN activity_segments s ON s.id=w.segment_id WHERE s.domain IS NOT NULL',
    )
    for (const { work_session_id, domain } of sites.iterate() as Iterable<{ work_session_id: string; domain: unknown }>) {
      if (!workSites.has(work_session_id)) workSites.set(work_session_id, new Set())
      workSites.get(work_session_id)!.add(domain)
    }
  }
  for (const r of rows('work_sessions')) {
    const title = assignment(r)
    if (!title) continue
    const bundles = strings(r.app_bundle_ids_json)
    const sites = [...(workSites.get(text(r.id)) ?? [])]
    if (!bundles || !sites.every(site => typeof site === 'string')) continue
    const apps = [...new Set([text(r.primary_bundle_id), ...bundles].filter(Boolean))]
    save('work_sessions', {
      kind: 'Assigned work',
      title,
      body: lines(text(r.title), apps.join(', ')),
      apps: [...apps, ...sites],
      at: time(r.started_at),
      end: time(r.ended_at),
    })
  }
  if (count('segment_attributions') && tables.has('activity_segments')) {
    const segments = src.prepare(
      "SELECT a.client_id, a.project_id, s.started_at, s.ended_at, s.primary_bundle_id, s.domain FROM segment_attributions a JOIN activity_segments s ON s.id=a.segment_id WHERE a.decision_source='user' AND a.rank=1",
    )
    for (const r of segments.iterate() as Iterable<Row>) {
      if (r.domain != null && typeof r.domain !== 'string') continue
      const title = assignment(r)
      if (title)
        save('segment_attributions', {
          kind: 'Assignment',
          title,
          body: lines(r.primary_bundle_id, r.domain),
          apps: [text(r.primary_bundle_id), text(r.domain)].filter(Boolean),
          at: time(r.started_at),
          end: time(r.ended_at),
        })
    }
  }

  const threads = new Map<number, Row>()
  for (const r of rows('ai_threads')) threads.set(Number(r.id), r)
  const conversations = new Map<string, Row[]>()
  for (const r of rows('ai_messages', ' ORDER BY created_at,id')) {
    if (r.thread_id != null && tables.has('ai_threads') && !threads.has(Number(r.thread_id))) continue
    if (r.role !== 'user' && r.role !== 'assistant') continue
    if (!text(r.content) || !Number.isFinite(time(r.created_at))) continue
    if (r.rating != null && r.rating !== 'up' && r.rating !== 'down') continue
    const id = r.thread_id == null ? 'old:' + r.conversation_id : String(r.thread_id)
    if (!conversations.has(id)) conversations.set(id, [])
    conversations.get(id)!.push(r)
  }
  const create = db.prepare('INSERT INTO chats(title) VALUES(?)')
  const message = db.prepare(`INSERT INTO chat_exchanges(chat_id,question,answer,asked_wall_ms,harness,model,state,v1_role,v1_rating)
    VALUES(?,?,?,?,'daylens-1','Daylens 1','answered',?,?)`)
  const linked = new Map<number, number>()
  const live = new Set<number>()
  const admitted = new Set<number>()
  for (const [id, messages] of conversations) {
    const thread = threads.get(Number(id))
    const title = text(thread?.title) || 'Daylens 1'
    const metadata = json(thread?.metadata_json ?? '{}')
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) invalidMetadata++
    const instructions = text((metadata as { settings?: Row } | null)?.settings?.instructions)
    const at = time(thread?.created_at ?? messages[0]?.created_at)
    const shown = messages.filter(m => visible(time(m.created_at), time(m.created_at) + 1, [], lines(title, text(m.content))))
    if (!shown.length && messages.length) continue
    if (!visible(at, at + 1, [], lines(title, instructions))) continue
    if (thread?.archived) {
      const body = lines(
        instructions && 'Instructions: ' + instructions,
        shown
          .map(
            m =>
              new Date(time(m.created_at)).toISOString() +
              ' · ' +
              (m.role === 'user' ? 'You' : 'Daylens') +
              (m.rating ? ' · ' + m.rating : '') +
              '\n' +
              text(m.content),
          )
          .join('\n'),
      )
      if (!save('ai_threads', { kind: 'Archived chat', title, body, at, end: time(shown.at(-1)?.created_at ?? at) + 1 })) continue
    } else {
      const cleanTitle = mask(title)
      const cleanInstructions = mask(instructions)
      if (cleanTitle !== title || cleanInstructions !== instructions) redacted('ai_threads')
      const chat = Number(create.run(cleanTitle).lastInsertRowid)
      if (thread) {
        linked.set(Number(id), chat)
        credit('ai_threads')
      }
      if (instructions) {
        message.run(chat, '', cleanInstructions, at, 'instructions', null)
        inserted++
      }
      for (const m of shown) {
        const content = mask(text(m.content))
        if (content !== m.content) redacted('ai_messages')
        message.run(chat, m.role === 'user' ? content : '', m.role === 'assistant' ? content : null, time(m.created_at), m.role, m.rating ?? null)
        inserted++
      }
    }
    credit('ai_messages', shown.length)
    if (thread) live.add(Number(id))
    for (const m of shown) admitted.add(Number(m.id))
  }

  for (const r of rows('ai_artifacts')) {
    if (r.thread_id != null && !live.has(Number(r.thread_id))) continue
    if (r.message_id != null && !admitted.has(Number(r.message_id))) continue
    let content = text(r.inline_content)
    if (!content && r.file_path) {
      if (!Number.isSafeInteger(r.id)) continue
      const file = snapshotText(folder, staging, text(r.file_path), 'result-' + r.id)
      if (file == null) continue
      content = file
    }
    save('ai_artifacts', {
      kind: 'Saved result',
      title: text(r.title),
      body: lines(text(r.summary), content),
      at: time(r.created_at),
      generated: true,
      chat: linked.get(Number(r.thread_id)),
    })
  }
  for (const r of rows('ai_surface_summaries')) {
    const key = text(r.scope_key)
    const app = key.startsWith('app:') ? key.split(':')[1] : null
    save('ai_surface_summaries', {
      kind: 'Summary',
      title: text(r.title) || key,
      body: text(r.summary_text),
      generated: true,
      apps: app ? [app] : [],
      ...period(key, time(r.updated_at)),
    })
  }
  for (const r of rows('daily_summaries')) {
    if (r.ai_summary)
      save('daily_summaries', { kind: 'Summary', title: text(r.date), body: text(r.ai_summary), generated: true, ...period(text(r.date), time(r.computed_at)) })
  }
  for (const r of rows('daily_memory_archive')) {
    save('daily_memory_archive', {
      kind: 'Day',
      title: text(r.date),
      body: text(r.archive_markdown) || text(r.archive_json),
      generated: true,
      ...period(text(r.date), time(r.created_at)),
    })
  }
  for (const r of rows('user_memory_facts')) {
    if (r.fact_key === 'memory_backfilled_at') continue
    const value = json(r.fact_value_json)
    if (value === undefined) continue
    const state = { redacted: false }
    save('user_memory_facts', {
      kind: 'Memory',
      title: text(r.subject),
      body: fact(value, state),
      redacted: state.redacted,
      at: time(r.updated_at),
      generated: true,
    })
  }
  for (const r of rows('context_patterns')) {
    if (r.status !== 'promoted' || r.pattern_type === 'override') continue
    const at = time(r.updated_at)
    if (visible(at, at + 1, [], text(r.pattern_key)))
      save('context_patterns', { kind: 'Pattern', title: text(r.label_suggestion), body: text(r.category_suggestion), at, generated: true })
  }
  for (const r of rows('workflow_signatures')) {
    const apps = strings(r.canonical_apps_json)
    if (!apps) continue
    save('workflow_signatures', {
      kind: 'Workflow',
      title: text(r.label),
      body: lines(text(r.dominant_category), apps.join(', ')),
      apps,
      at: time(r.computed_at),
      generated: true,
    })
  }

  for (const table of omitted) count(table)
  if (total.get() !== before + inserted) throw new Error('incomplete personal history')
  const log: string[] = []
  for (const [table, n] of counts) {
    const imported = kept.get(table) ?? 0
    if (imported > n) throw new Error('invalid personal record count')
    const redacted = redactions.get(table) ?? 0
    const metadata = table === 'ai_threads' && invalidMetadata ? ' invalid_metadata=' + invalidMetadata : ''
    log.push('v1 ' + table + ' read=' + n + ' kept=' + imported + ' omitted=' + (n - imported) + (redacted ? ' redacted=' + redacted : '') + metadata)
  }
  db.prepare("INSERT INTO meta(key,value) VALUES('v1_personal_imported','1')").run()
  return log
}

const omitted = [
  'ai_conversations',
  'ai_conversation_state',
  'ai_usage_events',
  'app_identities',
  'apps',
  'devices',
  'distraction_events',
  'timeline_block_labels',
  'workflow_occurrences',
  'artifacts',
  'artifact_mentions',
  'pattern_occurrences',
  'entity_suggestions',
  'work_session_segments',
  'work_session_evidence',
  'activity_segments',
  'daily_entity_rollups',
  'raw_window_sessions',
  'browser_context_events',
  'file_activity_events',
  'idle_periods',
  'work_context_observations',
  'focus_events',
  'live_app_session_snapshot',
  'derived_sessions',
  'derived_blocks',
  'derived_block_sessions',
  'derived_projection_runs',
  'derived_state_versions',
  'maintenance_runs',
  'rebuild_jobs',
  'schema_version',
  'website_visits_new',
  'workflow_runs',
  'block_attributions',
  'artifact_links',
  'app_profile_cache',
  'app_sessions_fts',
  'timeline_blocks_fts',
  'website_visits_fts',
  'ai_artifacts_fts',
]
