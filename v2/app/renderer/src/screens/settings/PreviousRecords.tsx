import { useState } from 'react'
import type { Previous } from '../../../../shared/settings.ts'
import { act, useQuery } from '../../lib/api.ts'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { Dialog } from '../../ui/overlays.tsx'
import { Row } from './Row.tsx'
import './previous.css'

export function PreviousRecords() {
  const { data, error } = useQuery({ q: 'has_previous' })
  const [open, setOpen] = useState(false)
  if (error) return <p className="settings-problem">Couldn’t read Daylens 1.</p>
  if (!data) return null
  return (
    <Row label="Daylens 1">
      <IconButton icon="calendar" label="Open Daylens 1" onClick={() => setOpen(true)} />
      {open && <Archive close={() => setOpen(false)} />}
    </Row>
  )
}

function caption(item: Omit<Previous, 'body'>) {
  return item.kind + (item.generated ? ' · AI' : '')
}

function Archive({ close }: { close: () => void }) {
  const [search, setSearch] = useState('')
  const [offset, setOffset] = useState(0)
  const [id, setId] = useState<number | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [problem, setProblem] = useState('')
  const list = useQuery({ q: 'previous', search, offset })
  const detail = useQuery<'previous_item'>(id === null ? null : { q: 'previous_item', id })
  const item = detail.current ? detail.data : null
  const back = () => {
    setConfirm(false)
    setProblem('')
    setId(null)
  }
  const change = async (a: 'export_previous' | 'remove_previous') => {
    if (!item) return
    setProblem('')
    const result = await act({ a, id: item.id }).catch(() => ({ ok: false }))
    if (!result.ok) setProblem(a === 'export_previous' ? 'Couldn’t export this record.' : 'Couldn’t delete this record.')
    else if (a === 'remove_previous') {
      if (list.data?.length === 1) setOffset(Math.max(0, offset - 40))
      list.refetch()
      back()
    }
  }
  return (
    <Dialog label="Daylens 1" onClose={close}>
      <div className="previous-head">
        {id !== null ? <IconButton icon="chevron-left" label="Back" onClick={back} /> : <Icon name="calendar" size={20} />}
        <h2>Daylens 1</h2>
        <IconButton icon="x" label="Close" onClick={close} />
      </div>
      {id === null ? (
        <>
          <label className="previous-search">
            <Icon name="search" />
            <input
              autoFocus
              type="search"
              aria-label="Search Daylens 1"
              placeholder="Search"
              value={search}
              onChange={e => {
                setSearch(e.target.value)
                setOffset(0)
              }}
            />
          </label>
          <div className="scroll previous-list" key={offset}>
            {list.error ? (
              <p>Couldn’t read the list.</p>
            ) : list.current && list.data?.length === 0 ? (
              <p>No results</p>
            ) : (
              list.data?.slice(0, 40).map(row => (
                <button type="button" key={row.id} onClick={() => setId(row.id)}>
                  <span>
                    <strong>{row.title}</strong>
                    <small>{caption(row)}</small>
                  </span>
                  <small>{new Date(row.start_ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</small>
                  <Icon name="chevron-right" size={12} />
                </button>
              ))
            )}
          </div>
          {(offset > 0 || (list.data?.length ?? 0) > 40) && (
            <div className="dialog-actions">
              <IconButton icon="chevron-left" label="Previous" disabled={!offset} onClick={() => setOffset(offset - 40)} />
              <IconButton icon="chevron-right" label="Next" disabled={(list.data?.length ?? 0) <= 40} onClick={() => setOffset(offset + 40)} />
            </div>
          )}
        </>
      ) : item ? (
        <>
          <article className="scroll previous-detail">
            <small>
              {caption(item)} · {new Date(item.start_ms).toLocaleString()}
              {item.end_ms > item.start_ms + 1 && ' to ' + new Date(item.end_ms).toLocaleString()}
            </small>
            <h2>{item.title}</h2>
            <p>{item.body}</p>
          </article>
          <div className="dialog-actions">
            {confirm ? (
              <>
                <Button onClick={() => setConfirm(false)} autoFocus>
                  Cancel
                </Button>
                <Button kind="danger" onClick={() => void change('remove_previous')}>
                  Delete record
                </Button>
              </>
            ) : (
              <>
                <IconButton icon="trash" label="Delete" onClick={() => setConfirm(true)} />
                <Button onClick={() => void change('export_previous')}>Export</Button>
              </>
            )}
          </div>
        </>
      ) : (
        <p>{detail.error || detail.current ? 'Record unavailable.' : '…'}</p>
      )}
      {problem && (
        <p role="alert" className="settings-problem">
          {problem}
        </p>
      )}
    </Dialog>
  )
}
