// Storage tables beyond capture's, one named migration per logical change.
import { assistantRequestsMigration } from './assistantRequests.ts'
import { changeLogMigration } from './changes.ts'
import { filesOf } from './derive.ts'
import type { Migration } from './migrations.ts'

const intervals: Migration = {
  name: 'intervals',
  // Derived from focus observations; deleting every row and rebuilding gives the same table.
  up: (db) =>
    db.exec(`
      CREATE TABLE intervals (
        id INTEGER PRIMARY KEY,
        obs_id INTEGER NOT NULL UNIQUE,
        start_wall_ms INTEGER NOT NULL,
        end_wall_ms INTEGER NOT NULL,
        tz_offset_min INTEGER NOT NULL,
        app_id TEXT,
        app_name TEXT,
        title TEXT,
        title_state TEXT,
        url TEXT,
        site TEXT,
        files TEXT
      );
      CREATE INDEX intervals_start ON intervals(start_wall_ms);
      CREATE INDEX intervals_app ON intervals(app_id);
      CREATE INDEX intervals_site ON intervals(site);
    `),
}

const hours: Migration = {
  name: 'hours',
  up: (db) =>
    db.exec(`
      CREATE TABLE hours (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        start_wall_ms INTEGER NOT NULL UNIQUE,
        end_wall_ms INTEGER NOT NULL,
        tz TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('facts', 'written')),
        title TEXT,
        summary TEXT,
        detail TEXT,
        outcome TEXT,
        sources TEXT NOT NULL DEFAULT '[]',
        suggestion TEXT,
        writer TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        needs_rewrite INTEGER NOT NULL DEFAULT 0,
        updated_wall_ms INTEGER NOT NULL
      );
    `),
}

const threads: Migration = {
  name: 'threads',
  // AUTOINCREMENT: an id is never handed out again, even after the thread is deleted.
  up: (db) =>
    db.exec(`
      CREATE TABLE threads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        created_wall_ms INTEGER NOT NULL,
        updated_wall_ms INTEGER NOT NULL
      );
      CREATE TABLE thread_hours (
        thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
        hour_id INTEGER NOT NULL REFERENCES hours(id) ON DELETE CASCADE,
        PRIMARY KEY (thread_id, hour_id)
      );
      CREATE INDEX thread_hours_hour ON thread_hours(hour_id);
    `),
}

const corrections: Migration = {
  name: 'corrections',
  up: (db) =>
    db.exec(`
      CREATE TABLE corrections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hour_id INTEGER NOT NULL REFERENCES hours(id) ON DELETE CASCADE,
        field TEXT NOT NULL CHECK (field IN ('title', 'summary', 'detail', 'outcome', 'suggestion')),
        text TEXT NOT NULL,
        created_wall_ms INTEGER NOT NULL,
        undone_wall_ms INTEGER
      );
      CREATE INDEX corrections_hour ON corrections(hour_id);
    `),
}

const deletions: Migration = {
  name: 'deletions',
  // Tombstones hold what was deleted (a range, an app, a site), never the deleted material.
  up: (db) =>
    db.exec(`
      CREATE TABLE deletions (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('range', 'source', 'site')),
        from_wall_ms INTEGER,
        to_wall_ms INTEGER,
        app_id TEXT,
        site TEXT,
        created_wall_ms INTEGER NOT NULL
      );
    `),
}

const settings: Migration = {
  name: 'settings',
  up: (db) => db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_wall_ms INTEGER NOT NULL)`),
}

const usageLedger: Migration = {
  name: 'usage_ledger',
  up: (db) =>
    db.exec(`
      CREATE TABLE usage_ledger (
        id INTEGER PRIMARY KEY,
        at_wall_ms INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('answer', 'hour')),
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cost_micro_usd INTEGER NOT NULL,
        ref TEXT
      );
      CREATE INDEX usage_ledger_at ON usage_ledger(at_wall_ms);
    `),
}

const planCache: Migration = {
  name: 'plan_cache',
  up: (db) =>
    db.exec(`
      CREATE TABLE plan_cache (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        plan TEXT NOT NULL,
        status TEXT NOT NULL,
        confirmed_wall_ms INTEGER NOT NULL,
        expires_wall_ms INTEGER,
        payload TEXT NOT NULL DEFAULT '{}'
      );
    `),
}

const assistantReads: Migration = {
  name: 'assistant_reads',
  up: (db) =>
    db.exec(`
      CREATE TABLE assistant_reads (
        id INTEGER PRIMARY KEY,
        assistant TEXT NOT NULL,
        at_wall_ms INTEGER NOT NULL,
        tool TEXT NOT NULL,
        from_wall_ms INTEGER NOT NULL,
        to_wall_ms INTEGER NOT NULL,
        query TEXT
      );
      CREATE INDEX assistant_reads_range ON assistant_reads(from_wall_ms);
    `),
}

const searchIndex: Migration = {
  name: 'search_index',
  // One document per distinct (hour, app, title, address), and one per hour's text. secure-delete makes FTS5
  // remove a deleted document's terms from the index instead of only masking them.
  up: (db) =>
    db.exec(`
      CREATE TABLE search_docs (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('activity', 'hour')),
        hour_start_wall_ms INTEGER NOT NULL,
        app_id TEXT NOT NULL DEFAULT '',
        app_name TEXT,
        title TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        site TEXT,
        files TEXT NOT NULL DEFAULT '',
        hour_id INTEGER,
        hour_text TEXT NOT NULL DEFAULT '',
        first_wall_ms INTEGER NOT NULL,
        last_wall_ms INTEGER NOT NULL,
        UNIQUE (kind, hour_start_wall_ms, app_id, title, url)
      );
      CREATE INDEX search_docs_hour ON search_docs(hour_id);
      CREATE INDEX search_docs_app ON search_docs(app_id);
      CREATE INDEX search_docs_site ON search_docs(site);
      CREATE VIRTUAL TABLE search USING fts5(
        title, address, files, hour_text,
        content = 'search_docs', content_rowid = 'id',
        tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3'
      );
      INSERT INTO search (search, rank) VALUES ('secure-delete', 1);
      CREATE TRIGGER search_docs_ai AFTER INSERT ON search_docs BEGIN
        INSERT INTO search (rowid, title, address, files, hour_text) VALUES (new.id, new.title, new.url, new.files, new.hour_text);
      END;
      CREATE TRIGGER search_docs_ad AFTER DELETE ON search_docs BEGIN
        INSERT INTO search (search, rowid, title, address, files, hour_text) VALUES ('delete', old.id, old.title, old.url, old.files, old.hour_text);
      END;
      CREATE TRIGGER search_docs_au AFTER UPDATE OF title, url, files, hour_text ON search_docs BEGIN
        INSERT INTO search (search, rowid, title, address, files, hour_text) VALUES ('delete', old.id, old.title, old.url, old.files, old.hour_text);
        INSERT INTO search (rowid, title, address, files, hour_text) VALUES (new.id, new.title, new.url, new.files, new.hour_text);
      END;
    `),
}

const searchPlainDeletes: Migration = {
  name: 'search_plain_deletes',
  // FTS5 secure-delete costs 0.26 ms per document (11 s to delete one app from 40 days). Deletions instead merge
  // the index in short steps before they are purged (Deleter.mergeSearchIfPending), which drops the deleted terms.
  up: (db) => db.exec(`INSERT INTO search (search, rank) VALUES ('secure-delete', 0)`),
}

const searchDocsByHour: Migration = {
  name: 'search_docs_by_hour',
  // Retention prunes documents by hour; without this every batch scans the whole table (856 ms cold at a year).
  up: (db) => db.exec('CREATE INDEX search_docs_hour_start ON search_docs(hour_start_wall_ms)'),
}

const pauses: Migration = {
  name: 'pauses',
  // Every pause, finished ones included: a line stamped inside a pause but delivered later is still refused.
  up: (db) => {
    db.exec(`
      CREATE TABLE pauses (
        id INTEGER PRIMARY KEY,
        since_wall_ms INTEGER NOT NULL,
        until_wall_ms INTEGER,
        ended_wall_ms INTEGER,
        gap_id INTEGER
      );
    `)
    const old = db.prepare(`SELECT value FROM settings WHERE key = 'pause'`).get() as { value: string } | undefined
    if (old) {
      const p = JSON.parse(old.value) as { from_wall_ms: number; until_wall_ms: number | null; gap_id: number }
      db.prepare('INSERT INTO pauses (since_wall_ms, until_wall_ms, gap_id) VALUES (?, ?, ?)').run(p.from_wall_ms, p.until_wall_ms, p.gap_id)
      db.exec(`DELETE FROM settings WHERE key = 'pause'`)
    }
  },
}

const threadsNeedRewrite: Migration = {
  name: 'threads_needs_rewrite',
  // A thread that outlives a deletion keeps its id but loses a title that may describe the deleted material.
  up: (db) => db.exec('ALTER TABLE threads ADD COLUMN needs_rewrite INTEGER NOT NULL DEFAULT 0'),
}

const assistantReadItems: Migration = {
  name: 'assistant_read_items',
  // What each read touched (hours, apps, sites), so a deletion removes exactly the reads that saw the material.
  up: (db) =>
    db.exec(`
      CREATE TABLE assistant_read_items (
        read_id INTEGER NOT NULL REFERENCES assistant_reads(id) ON DELETE CASCADE,
        hour_id INTEGER,
        app_id TEXT,
        site TEXT
      );
      CREATE INDEX assistant_read_items_read ON assistant_read_items(read_id);
      CREATE INDEX assistant_read_items_hour ON assistant_read_items(hour_id);
      CREATE INDEX assistant_read_items_app ON assistant_read_items(app_id);
      CREATE INDEX assistant_read_items_site ON assistant_read_items(site);
    `),
}

const deriveBackfill: Migration = {
  name: 'derive_backfill',
  // History captured before storage existed is derived in resumable steps from its first observation.
  up: (db) =>
    db.exec(`INSERT INTO meta (key, value) SELECT 'derive_backfill_from', CAST(min(event_wall_ms) AS TEXT) FROM observations HAVING count(*) > 0
             ON CONFLICT (key) DO UPDATE SET value = excluded.value`),
}

const fileNamesWithSpaces: Migration = {
  name: 'file_names_with_spaces',
  // File lists were joined with spaces, which cut a name like "Autumn menu proof.pdf" to its last word; some went unseen.
  up: (db) => {
    for (const table of ['intervals', 'search_docs']) {
      const update = db.prepare(`UPDATE ${table} SET files = ? WHERE rowid = ?`)
      for (const r of db.prepare(`SELECT rowid AS id, title, files FROM ${table} WHERE title IS NOT NULL`).all() as { id: number; title: string; files: string | null }[]) {
        const files = filesOf(r.title)
        if (files !== (r.files ?? '')) update.run(files, r.id)
      }
    }
  },
}

const deletionState: Migration = {
  name: 'deletion_state',
  // pending: in force, material still being removed in the background; done: removed; purged: also gone from disk.
  up: (db) => db.exec(`ALTER TABLE deletions ADD COLUMN state TEXT NOT NULL DEFAULT 'done' CHECK (state IN ('pending', 'done', 'purged'))`),
}

const deletionWork: Migration = {
  name: 'deletion_work',
  // What a deletion must still do, written with its tombstone, so a restart resumes from the list and not from
  // tables the deletion has already changed. Each item goes in the same transaction as its work.
  up: (db) =>
    db.exec(`
      CREATE TABLE deletion_work (
        tombstone_id INTEGER NOT NULL REFERENCES deletions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('doc_hour', 'hour', 'thread', 'read')),
        ref INTEGER NOT NULL,
        PRIMARY KEY (tombstone_id, kind, ref)
      ) WITHOUT ROWID;
    `),
}

const deletionFence: Migration = {
  name: 'deletion_fence',
  // What a pending deletion covers, as planned: readers and writers check this, not the hours' current contents,
  // which the deletion itself clears. Kept until the deletion is done, apart from the work list it ticks off.
  up: (db) =>
    db.exec(`
      CREATE TABLE deletion_fence (
        tombstone_id INTEGER NOT NULL REFERENCES deletions(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('hour', 'thread', 'read')),
        ref INTEGER NOT NULL,
        PRIMARY KEY (tombstone_id, kind, ref)
      ) WITHOUT ROWID;
      CREATE INDEX deletion_fence_ref ON deletion_fence(kind, ref);
    `),
}

const pausesByApp: Migration = {
  name: 'pauses_by_app',
  // A pause scoped to one app (a browser paused from the Daylens extension); null pauses everything.
  up: (db) => db.exec('ALTER TABLE pauses ADD COLUMN app_id TEXT'),
}

const deletionAnnounced: Migration = {
  name: 'deletion_announced',
  // The last terminal state announced, written with its announcement: a restart announces what a crash left unsaid.
  // Deletions from before this column are taken as announced.
  up: (db) =>
    db.exec(`
      ALTER TABLE deletions ADD COLUMN announced TEXT CHECK (announced IN ('done', 'purged'));
      UPDATE deletions SET announced = state WHERE state != 'pending';
    `),
}

// The rows presence is read from (agent attribution: when the person was away), by kind and time; focus rows, nearly all
// of the table, stay out of it. Queries name the same kinds so the planner can use it.
export const PRESENCE_KINDS = `kind IN ('session', 'power', 'input', 'presence')`
const observationsByPresenceKind: Migration = {
  name: 'observations_by_presence_kind',
  up: (db) => db.exec(`CREATE INDEX IF NOT EXISTS observations_presence ON observations(kind, event_wall_ms) WHERE ${PRESENCE_KINDS}`),
}

const exclusionPeriods: Migration = {
  name: 'exclusion_periods',
  // When each exclusion was in force: a log read later (an agent session's) is judged by the rules of its own time, so
  // what an app did while it was excluded stays out after the exclusion is removed. An open period is a rule in force.
  up: (db) =>
    db.exec(`
      CREATE TABLE exclusion_periods (
        id INTEGER PRIMARY KEY,
        match TEXT NOT NULL,
        value TEXT NOT NULL,
        from_wall_ms INTEGER NOT NULL,
        to_wall_ms INTEGER
      );
      CREATE INDEX exclusion_periods_rule ON exclusion_periods(match, value) WHERE to_wall_ms IS NULL;
    `),
}

const deletionAgent: Migration = {
  name: 'deletion_agent',
  // A deletion's agent plan, written with its tombstone: each session it touches, the spans of time whose records go,
  // whether it loses records, and how deep it sits under the session that started it. Crossed off as each finishes.
  up: (db) =>
    db.exec(`
      CREATE TABLE deletion_agent (
        tombstone_id INTEGER NOT NULL REFERENCES deletions(id) ON DELETE CASCADE,
        agent TEXT NOT NULL,
        session_id TEXT NOT NULL,
        spans TEXT NOT NULL,
        removes INTEGER NOT NULL,
        depth INTEGER NOT NULL,
        PRIMARY KEY (tombstone_id, agent, session_id)
      ) WITHOUT ROWID;
    `),
}

const deletionRows: Migration = {
  name: 'deletion_rows',
  // Rows a deletion removes by id, whatever their time: those "delete everything" finds dated after it, which a range
  // could not name without also taking what is recorded after the deletion. Crossed off as each goes.
  up: (db) =>
    db.exec(`
      CREATE TABLE deletion_rows (
        tombstone_id INTEGER NOT NULL REFERENCES deletions(id) ON DELETE CASCADE,
        tbl TEXT NOT NULL CHECK (tbl IN ('observations', 'intervals', 'capture_gaps', 'hours', 'agent_turns', 'agent_events', 'agent_sessions', 'agent_hosts', 'agent_sources')),
        ref INTEGER NOT NULL,
        PRIMARY KEY (tombstone_id, tbl, ref)
      ) WITHOUT ROWID;
    `),
}

const deletedSeqs: Migration = {
  name: 'deleted_seqs',
  // "Delete everything" refuses every observation a capture run had sent by then, whatever its time: a run never sends
  // a sequence number twice, so only an import of old observations can match, never capture after the deletion.
  up: (db) =>
    db.exec(`
      CREATE TABLE deleted_seqs (
        tombstone_id INTEGER NOT NULL REFERENCES deletions(id) ON DELETE CASCADE,
        run TEXT NOT NULL,
        max_seq INTEGER NOT NULL,
        PRIMARY KEY (tombstone_id, run)
      ) WITHOUT ROWID;
    `),
}

const pausesByHolder: Migration = {
  name: 'pauses_by_holder',
  // Who holds an app's pause: each browser profile's extension pauses its browser on its own, and resumes only its own
  // pause; the app is paused while any is in force. Null for a pause with no holder.
  up: (db) => db.exec('ALTER TABLE pauses ADD COLUMN holder TEXT'),
}

const hourObservations: Migration = {
  name: 'hour_observations',
  up: (db) => db.exec(`ALTER TABLE hours ADD COLUMN observations TEXT NOT NULL DEFAULT '[]'`),
}

const siteDeletionsEnd: Migration = {
  name: 'site_deletions_end',
  // A site deleted with no range was refused forever after; like an app's, the deletion ends when it was made.
  up: (db) => db.exec(`UPDATE deletions SET to_wall_ms = created_wall_ms WHERE kind = 'site' AND to_wall_ms IS NULL`),
}

const aiSends: Migration = {
  name: 'ai_sends',
  // Each send to an AI as it goes out, a retry included, and how it went: sending while it is out, then answered, or
  // failed when no answer came back. Kept apart from the usage ledger so no total counts a send. Sends made before it
  // are taken, as answered, from the usage recorded for them.
  up: (db) =>
    db.exec(`
      CREATE TABLE ai_sends (
        id INTEGER PRIMARY KEY,
        at_wall_ms INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('answer', 'hour', 'rewrite')),
        provider TEXT NOT NULL,
        ref TEXT,
        state TEXT NOT NULL DEFAULT 'sending' CHECK (state IN ('sending', 'answered', 'failed'))
      );
      CREATE INDEX ai_sends_at ON ai_sends(at_wall_ms);
      INSERT INTO ai_sends (at_wall_ms, kind, provider, ref, state) SELECT at_wall_ms, kind, provider, ref, 'answered' FROM usage_ledger ORDER BY id;
    `),
}

const chats: Migration = {
  name: 'chats',
  // Conversations in Chat, kept until the person deletes them. An answer is linked to every read of the record it
  // rests on, so whatever takes a read away (a deletion, retention) takes the question and answer with it.
  // AUTOINCREMENT, so a later question never takes the id a deleted one was sent under.
  up: (db) =>
    db.exec(`
      CREATE TABLE chats (id INTEGER PRIMARY KEY AUTOINCREMENT);
      CREATE TABLE chat_exchanges (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        question TEXT NOT NULL,
        asked_wall_ms INTEGER NOT NULL,
        harness TEXT NOT NULL,
        model TEXT NOT NULL,
        effort TEXT,
        state TEXT NOT NULL DEFAULT 'answering',
        answer TEXT,
        sources TEXT NOT NULL DEFAULT '[]',
        lookups TEXT NOT NULL DEFAULT '[]',
        worked_ms INTEGER,
        resets_wall_ms INTEGER,
        outdated INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX chat_exchanges_chat ON chat_exchanges(chat_id);
      CREATE TABLE chat_reads (
        exchange_id INTEGER NOT NULL REFERENCES chat_exchanges(id) ON DELETE CASCADE,
        read_id INTEGER NOT NULL REFERENCES assistant_reads(id) ON DELETE CASCADE,
        PRIMARY KEY (exchange_id, read_id)
      ) WITHOUT ROWID;
      CREATE INDEX chat_reads_read ON chat_reads(read_id);
      CREATE TRIGGER chat_read_deleted BEFORE DELETE ON assistant_reads BEGIN
        DELETE FROM chat_exchanges WHERE id IN (SELECT exchange_id FROM chat_reads WHERE read_id = OLD.id);
      END;
      CREATE TRIGGER chat_emptied AFTER DELETE ON chat_exchanges BEGIN
        DELETE FROM chats WHERE id = OLD.chat_id AND NOT EXISTS (SELECT 1 FROM chat_exchanges WHERE chat_id = OLD.chat_id);
      END;
      ${['corrected AFTER INSERT', 'correction_undone AFTER UPDATE OF undone_wall_ms'].map((when) => `
      CREATE TRIGGER chat_${when} ON corrections BEGIN
        UPDATE chat_exchanges SET outdated = 1 WHERE answer IS NOT NULL AND id IN (
          SELECT c.exchange_id FROM hours h JOIN assistant_reads r ON r.from_wall_ms < h.end_wall_ms AND r.to_wall_ms > h.start_wall_ms
          JOIN chat_reads c ON c.read_id = r.id WHERE h.id = NEW.hour_id);
      END;`).join('')}
    `),
}

export const STORAGE_MIGRATIONS: readonly Migration[] = [
  changeLogMigration,
  intervals,
  hours,
  threads,
  corrections,
  deletions,
  settings,
  usageLedger,
  planCache,
  assistantReads,
  searchIndex,
  searchPlainDeletes,
  searchDocsByHour,
  pauses,
  threadsNeedRewrite,
  assistantReadItems,
  deriveBackfill,
  deletionState,
  deletionWork,
  deletionFence,
  pausesByApp,
  deletionAnnounced,
  observationsByPresenceKind,
  exclusionPeriods,
  deletionAgent,
  deletionRows,
  deletedSeqs,
  pausesByHolder,
  hourObservations,
  fileNamesWithSpaces,
  siteDeletionsEnd,
  assistantRequestsMigration,
  { name: 'hour_edit_groups', up: (db) => db.exec('ALTER TABLE corrections ADD COLUMN edit_id INTEGER') },
  // Older grouped edits copied both fields, so neither can be assumed to be the person's words.
  { name: 'hour_edit_fields', up: (db) => db.exec('ALTER TABLE corrections ADD COLUMN field_edited INTEGER NOT NULL DEFAULT 0') },
  aiSends,
  chats,
  // Image bytes as the browser kept them, PNG or SVG.
  { name: 'site_icons', up: (db) => db.exec('CREATE TABLE site_icons (site TEXT PRIMARY KEY, image BLOB NOT NULL)') },
  // The name a person gave a chat; null goes by its first real question.
  { name: 'chat_titles', up: (db) => db.exec('ALTER TABLE chats ADD COLUMN title TEXT') },
  { name: 'observations_visits', up: (db) => db.exec("CREATE INDEX IF NOT EXISTS observations_visits ON observations(event_wall_ms) WHERE kind = 'visit'") },
  {
    name: 'previous_records',
    up: db => db.exec(`
      CREATE TABLE previous_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
        start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
        generated INTEGER NOT NULL, apps TEXT NOT NULL,
        chat_id INTEGER REFERENCES chats(id) ON DELETE CASCADE
      );
      CREATE INDEX previous_date ON previous_records(start_ms);
      CREATE INDEX previous_edits ON previous_records(end_ms) WHERE kind='Edit';
      CREATE INDEX previous_chat ON previous_records(chat_id);
      ALTER TABLE chat_exchanges ADD COLUMN v1_role TEXT;
      ALTER TABLE chat_exchanges ADD COLUMN v1_rating TEXT;
      CREATE INDEX previous_messages ON chat_exchanges(asked_wall_ms) WHERE v1_role IS NOT NULL;
    `),
  },
]
