// The org service's read: focus time for the firm, with what's kept out now left out, even time recorded before it was.
import type { ExclusionRule } from '../../capture/defaults.ts'
import { Privacy } from '../../capture/normalize.ts'
import type { OrgQuery, OrgSpans } from '../shared/org.ts'
import type { Handlers, Reader } from './queries.ts'

export function orgSpans(r: Reader, from: number, to: number): OrgSpans {
  const rules = r.db.prepare('SELECT match, value, label FROM exclusions').all() as ExclusionRule[]
  const kept = new Privacy(rules)
  const spans = r
    .spans(from, to)
    // Windows exclusions name the program file; an app id there is its path or file name.
    .filter((x) => !kept.excludes(x.app_id, x.app_id) && !kept.siteExcluded(x.site))
    .map((x) => ({ s: x.s, e: x.e, app_id: x.app_id, app: x.app_name, title: x.title, site: x.site }))
  const hours = [...r.writtenHours(from, to)].map(([start_ms, h]) => ({ start_ms, title: h.title, summary: h.summary }))
  return { spans, hours, cutoff_ms: r.cutoff() }
}

export const org: Handlers<OrgQuery> = {
  org_spans: ({ record }, q) => orgSpans(record, q.from, q.to),
}
