import { useLayoutEffect, useRef, useState } from 'react'
import type { PageAction } from '../../../../shared/page.ts'
import { act, useQuery } from '../../lib/api.ts'
import { Icon } from '../../ui/Icon.tsx'
import { pulse } from '../../ui/motion.ts'
import { useToast } from '../../ui/overlays.tsx'
import { ChatIcon } from './icons.tsx'
import { Page } from './Page.tsx'
import { pageDocument } from './pageDocument.ts'

// Taller than this and it opens on request; the rest of the conversation stays within reach.
const CLOSED = 380

/** The page an answer made. A long one shows its top and opens where it is. */
export function PageCard({ id }: { id: number }) {
  const { data: page } = useQuery({ q: 'chat_page', exchange_id: id })
  const [open, setOpen] = useState(false)
  const [tall, setTall] = useState(0)
  const view = useRef<HTMLDivElement>(null)
  const toast = useToast()
  useLayoutEffect(() => {
    const el = view.current?.firstElementChild
    if (!el) return
    const measure = () => setTall((el as HTMLElement).offsetHeight)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [page])
  if (!page) return null
  const long = tall > CLOSED + 60
  const make = async (a: PageAction['a'], button: HTMLElement) => {
    const r = await act({ a, title: page.title, html: pageDocument(page.title, view.current!.innerHTML) })
    if (!r.ok) return toast({ text: a === 'page_open' ? 'The page didn’t open. Try saving it.' : 'The page wasn’t saved. Try again.', error: true })
    if ((r.result as { saved?: boolean } | undefined)?.saved !== false) pulse(button)
  }
  return (
    <section className="chat-page" aria-label={page.title}>
      <div className="chat-page-acts">
        <button type="button" className="chat-icon-btn" title="Open in browser" aria-label="Open in browser" onClick={(e) => void make('page_open', e.currentTarget)}>
          <Icon name="open" size={15} />
        </button>
        <button type="button" className="chat-icon-btn" title="Save" aria-label="Save" onClick={(e) => void make('page_save', e.currentTarget)}>
          <ChatIcon name="save" size={15} />
        </button>
      </div>
      <div ref={view} className="chat-page-view" data-cut={(long && !open) || undefined} style={{ height: long ? (open ? tall : CLOSED) : undefined }}>
        <Page page={page} />
      </div>
      {long && (
        <button type="button" className="chat-page-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="chevron-down" size={14} />
          {open ? 'Show less' : 'Show all of it'}
        </button>
      )}
    </section>
  )
}
