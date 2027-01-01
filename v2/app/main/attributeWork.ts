import { reviewWork, type ReviewContext } from './cleanReview.ts'
import { cleanHours, type Observation } from './cleanHours.ts'
import { isPrivateWindow } from './cleanPrivacy.ts'
import { chooseProject, type CandidateClient } from './cleanProject.ts'
import type { Span } from '../reader/queries.ts'
import { publicSpans } from './syncQueue.ts'
import { appCuts } from '../shared/managedApps.ts'
import { kindOfWork } from '../reader/work.ts'
import type { DayBlock, SyncConfig } from '../shared/desktopSync.ts'
import type { DayView, HourRow } from '../shared/types.ts'
import { readAssignment } from '../shared/workEdit.ts'

export interface AttributionCorrection {
  match: 'title' | 'site' | 'app'
  value: string
  clientId: string | null
  projectId: string | null
  source?: { appId: string; site: string; after: number }
}

// What the dashboard calls the project of a client that has none. Every such client shares it, so it says nothing about whose work this is.
const DEFAULT_PROJECT = 'client work'
const unassigned = { clientId: null, projectId: null, confidence: null }
const display = (s: string | null, limit: number) => s?.replaceAll('\0', '').trim().slice(0, limit).toWellFormed() || null
const fold = (s: string) => s.normalize('NFKC').toLowerCase().trim()
const words = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const host = (s: string) => fold(s).replace(/^@/, '').replace(/\.+$/, '')

function within(site: string, domain: string): boolean {
  const suffix = host(domain)
  return !!suffix && (site === suffix || site.endsWith('.' + suffix))
}

// An unresolved correction must not fall through to the guess it was meant to replace.
function editedAssignment(config: SyncConfig, summary: string | null) {
  if (!summary) return
  const edit = readAssignment(summary)
  if (!edit) return /^(client|project)\s*:/i.test(summary) ? unassigned : undefined
  const client = edit.client && fold(edit.client)
  const project = edit.project && fold(edit.project)
  const clients = client ? config.clients.filter((c) => fold(c.name) === client) : config.clients
  if (client && clients.length !== 1) return unassigned
  if (!project) return client ? { clientId: clients[0]!.id, projectId: null, confidence: 1 } : unassigned
  // A site that sends no projects can still be told whose work it was.
  if (client && !config.projects.length) return { clientId: clients[0]!.id, projectId: null, confidence: 1 }
  const matches = config.projects.filter((p) => fold(p.name) === project && clients.some((c) => c.id === p.clientId))
  if (matches.length !== 1) return unassigned
  return { clientId: matches[0]!.clientId, projectId: matches[0]!.id, confidence: 1 }
}

// An hour-wide edit is evidence for a repeat only when it describes one identifiable foreground item.
export function correctionExample(config: SyncConfig, summary: string, spans: Span[], after: number): AttributionCorrection | undefined {
  if (spans.some(isPrivateWindow)) return
  if (config.appRules?.length && spans.some((span) => appCuts(config.appRules!, span.s, span.e, span.app_name, span.app_id).length)) return
  const first = spans[0]
  if (!first?.title || words(first.title).split(' ').length < 2) return
  const site = host(first.site ?? '')
  const value = fold(first.title)
  if (spans.some(s => s.app_id !== first.app_id || host(s.site ?? '') !== site || fold(s.title ?? '') !== value)) return
  const assigned = editedAssignment(config, summary)
  if (!assigned?.clientId) return
  return { match: 'title', value, clientId: assigned.clientId, projectId: assigned.projectId, source: { appId: first.app_id, site, after } }
}

/** A function is read only when a title turns on them, for a screen that needs the client and not the project. */
export type Corrections = readonly AttributionCorrection[] | (() => readonly AttributionCorrection[])

function matcher(config: SyncConfig, corrections: Corrections) {
  const ids = new Set(config.clients.map((c) => c.id))
  const clients = config.clients.map((c) => ({ ...c, terms: [c.name, c.code, ...c.aliases].map(words).filter(Boolean) }))
  const projects = config.projects.filter((p) => ids.has(p.clientId)).map((p) => ({ ...p, terms: [fold(p.name) === DEFAULT_PROJECT ? '' : p.name, p.code, ...p.keywords].map(words).filter(Boolean) }))

  // "Payroll" or "Annual audit" is as likely to be someone's own business. A code with a dash, or a keyword of several words, was chosen to say whose work it is.
  const ordinary = new Set(projects.flatMap(p => [p.name, ...p.keywords.filter(k => !/\s/.test(k.trim())), /[\s-]/.test(p.code.trim()) ? '' : p.code].map(words)))
  const rules = typeof corrections === 'function' ? [] : corrections.filter(r => !r.source)
  let examples: Map<string, AttributionCorrection[]> | undefined
  const learned = (title: string, appId: string, site: string, at: number) => {
    examples ??= Map.groupBy((typeof corrections === 'function' ? corrections() : corrections).filter(r => r.source), r => r.value)
    const past = examples.get(fold(title))?.filter(r => r.source && r.source.after <= at && r.source.appId === appId && r.source.site === site)
    return past && past.length >= 2 ? consensus(past, null) : unassigned
  }
  function consensus(matches: AttributionCorrection[], confidence: number | null) {
    const { clientId, projectId } = matches[0]!
    if (!clientId || !ids.has(clientId) || matches.some(r => r.clientId !== clientId || r.projectId !== projectId)) return unassigned
    if (projectId !== null && !projects.some(p => p.id === projectId && p.clientId === clientId)) return unassigned
    return { clientId, projectId, confidence }
  }

  return (title: string, app: string, site: string, edit: string, appId: string, at: number) => {
    const explicit = rules.filter((rule) => {
      if (rule.match === 'site') return within(site, rule.value)
      const value = fold(rule.value)
      return value && value === fold(rule.match === 'title' ? title : app)
    })
    if (explicit.length) return consensus(explicit, 1)

    // A mailbox or URL containing a client name is not a second, independent alias match.
    const emails: string[] = []
    const input = [title, edit, app].map((s) => {
      const text = s.replace(/https?:\/\/\S+/gi, ' ').replace(/(?<![\w.+%-])[\w.+%-]+@([\p{L}\p{N}.-]+)/gu, (_, domain: string) => {
        emails.push(host(domain))
        return ' '
      })
      return ' ' + words(text) + ' '
    })
    const matches = (term: string) => input.some((s) => s.includes(' ' + term + ' '))
    const hits = clients.filter((c) => c.terms.some(matches) || c.domains.some((d) => within(site, d)) || c.emailDomains.some((d) => emails.some((e) => within(e, d))))
    if (hits.length > 1) return unassigned
    const terms = projects.flatMap(p => p.terms.filter(matches))
    if (terms.length) {
      // A common service name can occur at several firms. Every clue must fit the same engagement.
      const jobs = projects.filter(p => (!hits.length || p.clientId === hits[0]!.id) && terms.every(term => p.terms.includes(term)))
      if (jobs.length !== 1) return unassigned
      if (!hits.length && terms.every(term => ordinary.has(term) && !input[1]!.includes(' ' + term + ' '))) return learned(title, appId, site, at)
      return { clientId: jobs[0]!.clientId, projectId: jobs[0]!.id, confidence: null }
    }
    // Even a repeatedly corrected template can move between clients. Require independent client evidence.
    if (!hits.length) return unassigned
    const clientId = hits[0]!.id
    if (typeof corrections !== 'function') {
      const inferred = learned(title, appId, site, at)
      if (inferred.clientId === clientId) return inferred
    }
    return { clientId, projectId: null, confidence: null }
  }
}

function activity(app: string, site: string, title: string): string {
  if (/\b(meeting|call|standup|conference)\b/i.test(title) || /^(zoom|google meet)$/i.test(app) || within(site, 'meet.google.com')) return 'Meeting'
  if (/\b(outlook|mail|thunderbird)\b/i.test(app) || within(site, 'mail.google.com')) return 'Email'
  if (site) return 'Web activity'
  if (/\b(word|excel|powerpoint|pages|numbers|keynote)\b/i.test(app)) return 'Document'
  return 'App activity'
}

// A day without spans has measured totals but no exact positions. Its titles can include untimed history visits.
function totals(hour: HourRow): Span[] {
  const apps = hour.facts.apps.filter((a) => a.ms > 0)
  const app = apps.length === 1 ? apps[0] : null
  const ms = apps.reduce((n, a) => n + a.ms, 0)
  return [{ s: hour.start_ms, e: hour.start_ms + ms, app_id: app?.id ?? '', app_name: app?.name ?? '', title: null, site: null, url: null }]
}

// A client's name here is more likely a chat with friends, a film or a job advert, so it takes the person to say it was work.
const PERSONAL_APPS = /^[\u200e\u200f\u202a-\u202e]*(vlc|(windows )?media player|(movies|films) & tv|whatsapp|messages|imessage|telegram|signal|messenger|wechat|viber|beeper|discord|facetime|instagram|facebook|tiktok|snapchat)\b/i
const PERSONAL_SITES = /^(.+\.)?(whatsapp\.com|telegram\.org|messenger\.com|messages\.google\.com|discord\.com|instagram\.com|facebook\.com|tiktok\.com|snapchat\.com|x\.com|twitter\.com|reddit\.com|pinterest\.com|youtube\.com|youtu\.be|netflix\.com|primevideo\.com|spotify\.com|music\.apple\.com|tv\.apple\.com|photos\.google\.com|linkedin\.com|indeed\.com|glassdoor\.com|jobinrwanda\.com|brightermonday\.[a-z.]+|myjobmag\.[a-z.]+)$|^(.+\.)?(jobs|careers)\..+$/
const personal = (span: Span, site: string) => site ? PERSONAL_SITES.test(site) || kindOfWork({ ...span, site }) === 'media' : PERSONAL_APPS.test(span.app_name ?? '') || kindOfWork({ ...span, app_name: span.app_name ?? '' }) === 'media'

/** `quiet`: an hour whose words don't count, as they can be about what was kept private. `whole`: the day with what is private or waiting still in it. */
export function daySnapshot(day: DayView, config: SyncConfig, corrections: Corrections = [], spans?: readonly Span[], quiet: (hour: HourRow) => boolean = () => false, whole: readonly Span[] = spans ?? [], breaks: { startMs: number; until: number }[] = [], review?: ReviewContext): DayBlock[] {
  if (config.cleanHours) return cleanSnapshot(day, config, corrections, spans ?? [], quiet, whole, breaks, review)
  const attribute = matcher(config, corrections)
  const muted: { startMs: number; until: number }[] = []
  const visible = (all: readonly Span[]) => config.appRules?.length ? all.flatMap((span) => {
    const cuts = appCuts(config.appRules!, span.s, span.e, span.app_name, span.app_id)
    muted.push(...cuts)
    return publicSpans([span], cuts)
  }) : all
  const ordered = spans && visible(spans.slice().sort((a, b) => a.s - b.s || a.e - b.e))
  const blocks: DayBlock[] = []
  let cursor = 0
  for (const hour of day.hours) {
    if (hour.gap || hour.from_history) continue
    const entries = ordered ?? visible(totals(hour))
    // What someone wrote helps to match the hour here. It never leaves this computer.
    const typed = !hour.edited || quiet(hour) || muted.some((x) => x.startMs < hour.end_ms && x.until > hour.start_ms) ? '' : [display(hour.title, 2048), display(hour.summary, 8192)].join('\n')
    const assignment = hour.edited ? editedAssignment(config, hour.summary) : undefined
    const until = Math.min(hour.end_ms, hour.recorded_until_ms ?? hour.end_ms)
    const items = new Set((whole.length ? whole : entries).filter((x) => x.s < until && x.e > hour.start_ms).map((x) => x.title ? JSON.stringify([x.app_id, x.site, fold(x.title)]) : x))
    const single = items.size === 1 && typeof [...items][0] === 'string'
    for (const span of entries) {
      const startMs = Math.max(hour.start_ms, span.s, cursor)
      const endMs = Math.min(until, span.e)
      if (endMs <= startMs) continue
      cursor = endMs
      const name = display(span.app_name, Infinity)
      const app = name === span.app_id || /[\\/:@]|\.(?!\d+\W*$)\w+\W*$/.test(name ?? '') ? null : display(name, 512)
      const site = host(span.site ?? '')
      const title = span.title ?? ''
      const theirs = personal(span, site)
      const own = theirs ? unassigned : attribute(title, app ?? '', site, '', span.app_id, startMs)
      // A client written on an hour can't speak for something else in it, like a doctor's email.
      const covered = single || !!own.clientId
      const match = (covered && assignment) || (covered && typed ? attribute(theirs ? '' : title, theirs ? '' : app ?? '', theirs ? '' : site, typed, span.app_id, startMs) : own)
      const attribution = covered && assignment ? 'corrected' : match.clientId ? 'auto' : null
      const description = activity(app ?? '', site, title)
      const prev = blocks.at(-1)
      if (prev && prev.startMs >= hour.start_ms && prev.endMs === startMs && prev.app === app && prev.label === description &&
          prev.clientId === match.clientId && prev.projectId === match.projectId && prev.confidence === match.confidence &&
          prev.attribution === attribution) {
        prev.endMs = endMs
      } else {
        blocks.push({ id: String(startMs), startMs, endMs, kind: 'work', app, label: description, summary: null, ...match, attribution })
      }
    }
  }
  return blocks
}

// Keep exact foreground intervals for sync, including the holes in a joined block.
function cleanSnapshot(day: DayView, config: SyncConfig, corrections: Corrections, spans: readonly Span[],
  quiet: (hour: HourRow) => boolean, whole: readonly Span[], breaks: { startMs: number; until: number }[], review?: ReviewContext): DayBlock[] {
  const clients: CandidateClient[] = config.clients.map(c => ({
    id: c.id, name: c.name, aliases: c.aliases,
    projects: config.projects.filter(p => p.clientId === c.id).map(p => ({
      id: p.id, name: p.name, signals: [p.code, ...p.keywords], assigned: true,
    })),
  }))
  const cuts = [...breaks]
  for (const s of whole) {
    if (isPrivateWindow(s)) cuts.push({ startMs: s.s, until: s.e })
    else if (config.appRules?.length) cuts.push(...appCuts(config.appRules, s.s, s.e, s.app_name, s.app_id))
  }
  const observations: Observation[] = cuts.map(({ startMs, until }) => ({
    startMs, endMs: until, private: true, app_id: '', app_name: '', site: null, url: null, title: null,
  }))
  const visible = publicSpans(spans, cuts).sort((a, b) => a.s - b.s || a.e - b.e)
  let past: Map<string, AttributionCorrection[]> | undefined
  for (const h of day.hours) {
    if (h.gap || h.from_history) continue
    const until = Math.min(h.end_ms, h.recorded_until_ms ?? h.end_ms)
    const edit = h.edited && !quiet(h) && !cuts.some(x => x.startMs < until && x.until > h.start_ms)
      ? editedAssignment(config, h.summary) : undefined
    const items = edit && whole.filter(x => x.s < until && x.e > h.start_ms)
    const single = items && items.every(x => x.title && x.title === items[0]?.title &&
      x.app_id === items[0].app_id && x.site === items[0].site)
    for (const span of visible) {
      const startMs = Math.max(h.start_ms, span.s)
      const endMs = Math.min(until, span.e)
      if (startMs >= endMs) continue
      const w: Observation = { ...span, startMs, endMs }
      if (w.title && edit) {
        const match = chooseProject(w.title, clients, [])
        const named = match.clientId ?? match.suggestions[0]?.clientId
        if (single || (named && (!edit.clientId || named === edit.clientId))) w.edit = edit
      }
      if (w.title && !w.edit && config.projects.length) {
        past ??= Map.groupBy(typeof corrections === 'function' ? corrections() : corrections, r => r.value)
        const hits = past.get(fold(w.title))?.filter(r => r.source && r.source.after <= startMs &&
          r.source.appId === w.app_id && r.source.site === host(w.site ?? ''))
        if (hits && new Set(hits.map(r => r.source!.after)).size >= 2 &&
            hits.every(r => r.projectId === hits[0]!.projectId && r.clientId === hits[0]!.clientId))
          w.learned = hits[0]!.projectId ?? undefined
      }
      observations.push(w)
    }
  }
  reviewWork(observations, clients, config.timeZone, review)
  const blocks = cleanHours(observations, clients, [], config.timeZone)
  const result: DayBlock[] = blocks.flatMap(b => b.parts.map(({ startMs, endMs, app }): DayBlock => ({
    id: String(startMs), startMs, endMs, groupStartMs: b.startMs, kind: 'work', app, label: b.title, summary: null,
    clientId: b.client.id, projectId: b.project?.id ?? null, confidence: b.corrected ? 1 : b.project ? 0.9 : 0.5,
    attribution: b.corrected ? 'corrected' : 'auto',
  })))
  // The local share preview and retractions also need the work we couldn't match.
  const used = result.map(b => ({ startMs: b.startMs, until: b.endMs }))
  let cursor = 0
  for (const w of publicSpans(observations.filter(w => !w.private).map(w => ({ s: w.startMs, e: w.endMs })), used)) {
    const startMs = Math.max(cursor, w.s)
    if (startMs >= w.e) continue
    result.push({ id: String(startMs), startMs, endMs: w.e, kind: 'work', app: null, label: null, summary: null,
      ...unassigned, attribution: null })
    cursor = w.e
  }
  return result.sort((a, b) => a.startMs - b.startMs)
}
