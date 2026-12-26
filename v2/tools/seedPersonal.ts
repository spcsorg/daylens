import Database from 'better-sqlite3'
import { existsSync } from 'node:fs'
import path from 'node:path'

export function personalRows(at: number, id: number): Record<string, Record<string, string | number | null>[]> {
  const key = 'example-' + id
  const date = new Date(at).toISOString().slice(0, 10)
  const created = { created_at: at, updated_at: at }
  const app = 'example.draw'
  const start = { start_time: at, end_time: at + 600000 }
  const work = { started_at: at, ended_at: at + 600000, duration_ms: 600000, primary_bundle_id: app, device_id: key }
  const project = { client_id: key, project_id: key }
  return {
    app_sessions: [{ id, ...start, bundle_id: app, app_name: 'Draw', duration_sec: 600, window_title: 'Map of the island' }],
    timeline_blocks: [
      {
        id: key,
        date,
        ...start,
        block_kind: 'work',
        dominant_category: 'design',
        label_current: 'Old title',
        label_source: 'user',
        narrative_current: null,
        heuristic_version: '1',
        computed_at: at,
        invalidated_at: null,
      },
    ],
    timeline_block_members: [{ block_id: key, member_type: 'app_session', member_id: String(id), ...start }],
    timeline_block_labels: [{ id: key, block_id: key, label: 'Old title', source: 'user', created_at: at }],
    block_label_overrides: [{ block_id: key, label: 'Harbour map', narrative: 'Put the ferry stop on the east bank.', updated_at: at }],
    focus_sessions: [{ id, ...start, label: 'Coastline', target_minutes: 10, planned_apps: '["Draw"]', reflection_note: 'Try a thinner line.' }],
    category_overrides: [{ bundle_id: app + id, category: 'Design', updated_at: at }],
    ai_threads: [
      {
        id,
        title: 'Ferry times',
        ...created,
        last_message_at: at + 1,
        archived: 0,
        metadata_json: JSON.stringify({ settings: { instructions: 'Keep it short.' } }),
      },
      { id: id + 1, title: 'Older plans', ...created, last_message_at: at, archived: 1, metadata_json: '{}' },
    ],
    ai_conversations: [{ id, created_at: at }],
    ai_messages: [
      { id, thread_id: id, conversation_id: id, role: 'user', content: 'When is the last crossing?', created_at: at, rating: null },
      { id: id + 1, thread_id: id, conversation_id: id, role: 'assistant', content: 'The last boat leaves at six.', created_at: at + 1, rating: 'up' },
      { id: id + 2, thread_id: id + 1, conversation_id: id, role: 'user', content: 'Check the tide.', created_at: at, rating: null },
    ],
    ai_artifacts: [
      {
        id,
        thread_id: id,
        message_id: id + 1,
        kind: 'text',
        title: 'Ferry guide',
        summary: 'Travel notes',
        inline_content: 'Board at Pier 3.',
        file_path: null,
        mime_type: 'text/plain',
        created_at: at,
      },
    ],
    ai_surface_summaries: [
      {
        scope_type: 'timeline_week',
        scope_key: 'week:' + date,
        job_type: 'week_review',
        title: 'Week on the island',
        summary_text: 'Finished the map.',
        input_signature: key,
        ...created,
      },
    ],
    daily_memory_archive: [{ date, archive_markdown: 'Revised the key.', archive_json: '{}', created_at: at }],
    user_memory_facts: [{ id: key, fact_type: 'preference', fact_key: key, subject: 'Map colours', fact_value_json: '{"sea":"blue"}', ...created }],
    workflow_signatures: [
      {
        id: key,
        signature_key: key,
        label: 'Prepare for print',
        dominant_category: 'Design',
        canonical_apps_json: '["example.draw"]',
        rule_version: '1',
        computed_at: at,
      },
    ],
    devices: [{ id: key, hostname: 'Studio', platform: 'desktop', created_at: at }],
    clients: [{ id: key, name: id === 700000 ? 'East Bay' : 'East Bay ' + id, status: 'active', color: 'blue', ...created }],
    client_aliases: [{ id: key, client_id: key, alias: 'Bay ' + id, alias_normalized: 'bay ' + id, source: 'user', created_at: at }],
    projects: [{ id: key, client_id: key, name: 'Island guide', status: 'active', code: id === 700000 ? 'IG' : 'G' + id, color: 'teal', ...created }],
    project_aliases: [{ id: key, project_id: key, alias: 'Guide ' + id, alias_normalized: 'guide ' + id, source: 'user', created_at: at }],
    attribution_rules: [
      {
        id: key,
        ...project,
        signal_type: 'title',
        operator: 'contains',
        pattern: 'Harbour',
        scope_bundle_id: app,
        weight: 1,
        source: 'user',
        status: 'active',
        ...created,
      },
    ],
    work_sessions: [
      {
        id: key,
        ...work,
        ...project,
        active_ms: 600000,
        idle_ms: 0,
        attribution_status: 'attributed',
        title: 'Sketch roads',
        app_bundle_ids_json: '["example.draw"]',
        ...created,
      },
    ],
    activity_segments: [
      { id: key, ...work, domain: null, input_score: 1, attention_score: 1, idle_ratio: 0, class: 'active', raw_session_ids_json: '[]', created_at: at },
    ],
    segment_attributions: [
      { id: key, segment_id: key, ...project, score: 1, confidence: 1, rank: 1, decision_source: 'user', matched_signals_json: '[]', created_at: at },
    ],
  }
}

export function seedPersonal(db: Database.Database, at: number, days: number, create = false) {
  const inserts = new Map<string, Database.Statement>()
  db.transaction(() => {
    for (let day = 0; day < days; day++) {
      for (const [table, rows] of Object.entries(personalRows(at - day * 86400000, 700000 + day * 10))) {
        for (const row of rows) {
          if (!inserts.has(table)) {
            const columns = Object.keys(row)
            if (create)
              db.exec(
                'CREATE TABLE ' +
                  table +
                  ' (' +
                  columns.map(k => k + (k === 'id' ? ' ' + (typeof row[k] === 'number' ? 'INTEGER' : 'TEXT') + ' PRIMARY KEY' : '')).join(',') +
                  ')',
              )
            inserts.set(table, db.prepare('INSERT INTO ' + table + ' (' + columns.join(',') + ') VALUES (' + columns.map(k => '@' + k).join(',') + ')'))
          }
          inserts.get(table)!.run(row)
        }
      }
    }
  })()
}

if (import.meta.main) {
  const file = process.argv[2]
  if (!file || !existsSync(path.join(path.dirname(file), '.synthetic-profile'))) throw new Error('Disposable profile required')
  const db = new Database(file, { fileMustExist: true })
  try {
    seedPersonal(db, new Date().setHours(9, 0, 0, 0) - 86400000, 1)
  } finally {
    db.close()
  }
}
