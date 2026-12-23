// A page Chat made, as a file: opened in the person's browser, or saved where they choose.
import { rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { app, dialog, shell } from 'electron'
import type { PageAction } from '../../shared/page.ts'
import type { ActionHandlers, Ctx } from './context.ts'

const MOST_CHARS = 5_000_000
// Pages opened in a browser hold the person's record, so they go when Daylens next starts or quits.
const dir = () => path.join(app.getPath('temp'), 'daylens-pages')

export function clearPages(): void {
  try {
    rmSync(dir(), { recursive: true, force: true })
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

const fileName = (title: string) => `${String(title).replace(/[^\p{L}\p{N} .,()&-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Page'}.html`

export const pages: ActionHandlers<PageAction> = {
  page_open: async (ctx, a) => {
    const html = await whole(ctx, a.html)
    await mkdir(dir(), { recursive: true, mode: 0o700 })
    const file = path.join(dir(), fileName(a.title))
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
