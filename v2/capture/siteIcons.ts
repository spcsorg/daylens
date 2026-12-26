// The icons of the sites in the record, taken from the icon databases browsers keep beside their history. Nothing is
// fetched. A deletion or retention removes an icon once no page of its site is left (storage/deletion.ts).

import type Database from 'better-sqlite3'
import { siteName } from '../storage/derive.ts'
import { immediate } from '../storage/tx.ts'

type Family = 'chromium' | 'firefox'

export const ICON_FILE: Record<Family, string> = { chromium: 'Favicons', firefox: 'favicons.sqlite' }

// Firefox keeps a site's /favicon.ico as a root icon, for pages that name no icon of their own.
const PAGES: Record<Family, string> = {
  chromium: 'SELECT page_url, icon_id FROM icon_mapping',
  firefox: `SELECT p.page_url, i.icon_id FROM moz_pages_w_icons p JOIN moz_icons_to_pages i ON i.page_id = p.id
            UNION ALL SELECT icon_url, id FROM moz_icons WHERE root = 1`,
}
const IMAGES: Record<Family, string> = {
  chromium: 'SELECT width, image_data AS image FROM favicon_bitmaps WHERE icon_id = ? AND length(image_data) > 0',
  firefox: 'SELECT width, data AS image FROM moz_icons WHERE id = ? AND length(data) > 0',
}
const LARGEST = 64
// The width Firefox gives an SVG.
const SCALABLE = 65535

/** Sites in the record with no icon saved. */
export function sitesWithoutIcon(db: Database.Database, afterId = 0): string[] {
  // Read only newly committed documents between retries. A site index scan would revisit every page.
  const source = afterId ? 'search_docs NOT INDEXED' : 'search_docs'
  return db.prepare(`SELECT DISTINCT site FROM ${source} WHERE id > ? AND site IS NOT NULL AND site NOT IN (SELECT site FROM site_icons)`).pluck().all(afterId) as string[]
}

/** The icon most of each site's pages use, at the largest size up to 64 pixels. */
export function readIcons(db: Database.Database, family: Family, sites: ReadonlySet<string>): Map<string, Buffer> {
  const uses = new Map<string, Map<number, number>>()
  for (const [url, icon] of db.prepare(PAGES[family]).raw().iterate() as Iterable<[string, number]>) {
    const host = /^https?:\/\/([^/:?#]+)/.exec(url)?.[1]
    const site = host && siteName(host)
    if (!site || !sites.has(site)) continue
    let icons = uses.get(site)
    if (!icons) uses.set(site, (icons = new Map()))
    icons.set(icon, (icons.get(icon) ?? 0) + 1)
  }
  const images = db.prepare(IMAGES[family])
  const out = new Map<string, Buffer>()
  for (const [site, icons] of uses) {
    const size = (width: number) => (width === SCALABLE ? LARGEST : width <= LARGEST ? width : -width)
    const best = [...icons]
      .flatMap(([id, pages]) => (images.all(id) as { width: number; image: Buffer }[]).map((i) => ({ pages, size: size(i.width), image: i.image })))
      .sort((a, b) => b.pages - a.pages || b.size - a.size)[0]
    if (best) out.set(site, best.image)
  }
  return out
}

/** Saves icons whose site is still in the record: one deleted while they were read is left out. */
export function saveIcons(db: Database.Database, icons: ReadonlyMap<string, Buffer>): void {
  const save = db.prepare('INSERT OR REPLACE INTO site_icons (site, image) SELECT @site, @image WHERE EXISTS (SELECT 1 FROM search_docs WHERE site = @site)')
  immediate(db, () => {
    for (const [site, image] of icons) save.run({ site, image })
  })
}
