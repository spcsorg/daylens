// A page Chat makes. The AI says what it shows and writes its words; Daylens counts, draws and saves it.

/** Time on an app, a site, or one page, file or window. */
export interface PageRow {
  name: string
  app_id: string | null
  site: string | null
  ms: number
}

export type PageUnit = 'day' | 'week' | 'month'

/** An element of a page the AI designed: words, an amount, an icon, or a plain tag around others. */
export type OwnNode = string | { ms: number } | { icon: { name: string; app_id: string | null; site: string | null } } | { tag: string; class: string; vars?: Record<string, number>; children: OwnNode[] }

export type PageBlock =
  | { show: 'text'; title: string | null; text: string }
  // All the time in the span, and the days that have any.
  | { show: 'total'; ms: number; days: number }
  // Longest first; `rest` is what was left out.
  | { show: 'rows'; title: string; as: 'bars' | 'pie'; rows: PageRow[]; rest: { count: number; ms: number } | null }
  // Every stretch counts once. The last may be everything no group took, with color 0.
  // `over` is each group's time in each column, in the groups' order, when they are shown over time.
  | { show: 'groups'; title: string; as: 'bar' | 'pie' | 'columns'; groups: { name: string; ms: number; color: number; rows: PageRow[] }[]; over: { unit: PageUnit; columns: { from: string; ms: number[] }[] } | null }
  // `part` is the time on `of`, the app or site the block is about, both null when it is about everything. `from` is a
  // column's first day.
  | { show: 'over_time'; title: string; as: 'columns' | 'line'; unit: PageUnit; of: Omit<PageRow, 'ms'> | null; columns: { from: string; ms: number; part: number | null }[] }
  // Monday first, then by hour of the day.
  | { show: 'hours'; title: string; week: number[][] }
  // The AI's own design, with its styles, which reach nothing outside it.
  | { show: 'own'; css: string; nodes: OwnNode[] }

export interface PageView {
  title: string
  // Local dates, both included.
  from: string
  to: string
  // Apps and sites left out of all of it.
  without: string[]
  blocks: PageBlock[]
}

export type PageAction =
  // The page as a file of its own, opened in the person's browser or saved where they choose. Its icons are filled in here.
  | { a: 'page_open'; title: string; html: string }
  | { a: 'page_save'; title: string; html: string }
