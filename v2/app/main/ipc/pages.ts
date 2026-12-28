// A page Chat made, as a file: opened in the person's browser, or saved where they choose.
import { readdirSync, rmSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { app, dialog, shell } from 'electron'
import type { PageAction } from '../../shared/page.ts'
import { PERSONAL_TEST } from '../testEnv.ts'
import type { ActionHandlers, Ctx } from './context.ts'

const MOST_CHARS = 5_000_000
// Clearing another Daylens's would take away pages it has open.
const PREFIX = PERSONAL_TEST ? 'daylens-test-page-' : 'daylens-page-'

/** Pages opened in a browser hold the person's record, so they go when Daylens starts or quits, or any of it is deleted. */
export function clearPages(): void {
  const temp = app.getPath('temp')
  try {
    for (const name of readdirSync(temp)) if (name.startsWith(PREFIX)) rmSync(path.join(temp, name), { recursive: true, force: true })
  } catch {}
}

/** The page on its own: its icons, which only Daylens can draw, become part of it. */
async function whole(ctx: Ctx, html: string): Promise<string> {
  if (typeof html !== 'string' || html.length > MOST_CHARS) throw new Error('This page is too long.')
  const icons = new Map<string, string>()
  for (const [, url] of html.matchAll(/src="(daylens-icon:\/\/[^"]+)"/g)) {
    if (icons.has(url!)) continue
    const icon = await ctx.icon(new URL(url!))
    icons.set(url!, icon ? `data:${icon.type};base64,${Buffer.from(icon.bytes).toString('base64')}` : 'data:,')
  }
  return html.replace(/src="(daylens-icon:\/\/[^"]+)"/g, (_, url: string) => `src="${icons.get(url)}"`)
}

const fileName = (title: string) => `${String(title).replace(/^[\s.]+/, '').replace(/[^\p{L}\p{N} .,()&-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Page'}.html`

export const pages: ActionHandlers<PageAction> = {
  page_open: async (ctx, a) => {
    const html = await whole(ctx, a.html)
    // A new folder only this person can open: on Linux the temporary folder is shared.
    const file = path.join(await mkdtemp(path.join(app.getPath('temp'), PREFIX)), fileName(a.title))
    await writeFile(file, html, { mode: 0o600 })
    const failed = await shell.openPath(file)
    return failed ? { ok: false, error: failed } : { ok: true }
  },
  page_save: async (ctx, a) => {
    const html = await whole(ctx, a.html)
    const win = ctx.win()
    const at = { defaultPath: path.join(app.getPath('downloads'), fileName(a.title)), filters: [{ name: 'Web page', extensions: ['html'] }] }
    const { filePath } = await (win ? dialog.showSaveDialog(win, at) : dialog.showSaveDialog(at))
    if (!filePath) return { ok: true, result: { saved: false } }
    await writeFile(filePath, html)
    return { ok: true, result: { saved: true } }
  },
}
