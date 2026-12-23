// Where time went: a site by its name, else the app. Apps and Month count it the same way.
import type { Place } from '../shared/apps.ts'
import { OTHER_PAGES, siteKey, siteTitle } from '../shared/sites.ts'
import type { Span } from './queries.ts'
import { isBrowser } from './work.ts'

type Named = Omit<Place, 'ms'>

/** What time counts under: the site, never the browser it was in, else the app. One name is one place, so Claude's site and app are together. */
export function placing(): (x: Span) => Named {
  // Every window switch of a month asks, and there are only so many sites and apps.
  const places = new Map<string, Named>()
  return (x) => {
    const key = siteKey(x) ?? x.app_id
    let place = places.get(key)
    if (!place) {
      const name = x.site ? siteTitle(x.site, x.url) : isBrowser(x.app_name) ? OTHER_PAGES : x.app_name
      places.set(key, (place = { id: name.toLowerCase(), name, app_id: x.site || name === OTHER_PAGES ? null : x.app_id, site: x.site }))
    }
    return place
  }
}

/** The time under each key, longest first. */
export function totals<T, K>(xs: readonly T[], key: (x: T) => K, ms: (x: T) => number): [K, number][] {
  const by = new Map<K, number>()
  for (const x of xs) by.set(key(x), (by.get(key(x)) ?? 0) + ms(x))
  return [...by].sort((a, b) => b[1] - a[1])
}
export const length = (x: Span) => x.e - x.s

/** Each place and its time, longest first. */
export function placesOf(spans: readonly Span[], placeOf = placing()): Place[] {
  const shown = new Map<string, Named>()
  for (const x of spans) {
    const p = placeOf(x)
    // An app's own icon stands for its site's too.
    if (!shown.has(p.id) || (p.app_id && !shown.get(p.id)!.app_id)) shown.set(p.id, p)
  }
  return totals(spans, (x) => placeOf(x).id, length).map(([id, ms]) => ({ ...shown.get(id)!, ms }))
}
