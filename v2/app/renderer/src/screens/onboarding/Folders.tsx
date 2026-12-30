import { useEffect, useState } from 'react'
import { pickedAi, type FirmAi } from '../../../../shared/firm.ts'
import type { FolderSelection } from '../../../../shared/onboarding.ts'
import { act } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import './folders.css'

interface FoldersData {
  ai?: FirmAi | null
  departments: { id: string; name: string }[]
  clients: { id: string; name: string; code: string; departments: string[] }[]
  selected: FolderSelection
}

function foldersOf(result: unknown): FoldersData | null {
  const data = (result as { data?: FoldersData } | null)?.data
  const named = (x: { id: string; name: string }) => typeof x?.id === 'string' && typeof x.name === 'string'
  return data && Array.isArray(data.departments) && data.departments.every(named)
    && Array.isArray(data.clients) && data.clients.every((c) => named(c) && typeof c.code === 'string' && Array.isArray(c.departments))
    && Array.isArray(data.selected?.clientIds) ? data : null
}

export function Folders({ onDone, editing = false }: { onDone: (settings: { ai?: FirmAi | null }) => void; editing?: boolean }) {
  const [folders, setFolders] = useState<FoldersData>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [reload, setReload] = useState<{ keep?: FolderSelection }>({})
  const [departmentId, setDepartment] = useState<string | null>(null)
  const [clientIds, setClients] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const finish = () => onDone({ ai: pickedAi(folders) })

  useEffect(() => {
    let active = true
    void act({ a: 'work_folders' }).then((r) => {
      if (!active) return
      if (!r.ok && r.error === 'missing') {
        if (!editing) return onDone({})
        return setError('Your firm’s server doesn’t have folders yet.')
      }
      const data = r.ok && foldersOf(r.result)
      if (!data) return setError('We couldn’t load your folders. Check your connection and try again.')
      if (!editing && !data.departments.length && !data.clients.length) return onDone({ ai: pickedAi(data) })
      setFolders(data)
      const previous = reload.keep ?? data.selected
      const eligible = new Set(data.clients.map((c) => c.id))
      const department = data.departments.find((d) => d.id === previous.departmentId)
      setDepartment(department?.id ?? (data.departments.length === 1 ? data.departments[0]!.id : null))
      setClients(previous.clientIds.filter((id) => eligible.has(id)))
    }, () => {
      if (active) setError('We couldn’t load your folders. Try again.')
    })
    return () => { active = false }
  }, [reload])

  const save = async () => {
    setSaving(true)
    setError('')
    const r = await act({ a: 'work_folders', selection: { departmentId, clientIds } }).catch(() => null)
    setSaving(false)
    const saved = r?.ok && foldersOf(r.result)
    if (saved) return onDone({ ai: pickedAi(saved) })
    setError((r && !r.ok && r.message) || 'We couldn’t save your folders. Check your connection and try again.')
  }

  const { departments = [], clients = [] } = folders ?? {}
  const empty = !departments.length && !clients.length
  const names = Map.groupBy(clients, (c) => c.name)
  const needle = search.trim().toLowerCase()
  const inDepartment = (c: FoldersData['clients'][number]) => Number(!!departmentId && c.departments.includes(departmentId))
  const shown = clients.filter((c) => (c.name + ' ' + c.code).toLowerCase().includes(needle)).sort((a, b) => inDepartment(b) - inDepartment(a))
  const title = 'Your folders'
  const intro = !clients.length ? 'Pick your department. You can choose clients in Settings once they’re assigned to you.'
    : departments.length > 1 ? 'Pick your department and the clients you work with most. Their projects will appear first in your timesheet.'
    : 'Choose the clients you work with most. Their projects will appear first in your timesheet.'
  const refresh = () => {
    setError('')
    setSearch('')
    setFolders(undefined)
    setReload({ keep: folders ? { departmentId, clientIds } : reload.keep })
  }
  return (
    <div className="wl-content folders">
      <div className="wl-heading">
        {editing ? <h2>{title}</h2> : <h1>{title}</h1>}
        {!folders ? !error && <p role="status">Loading your folders…</p> : empty ? (
          <p>Your firm hasn’t assigned you a department or clients yet. You can choose them later in Settings.</p>
        ) : (
          <p>{intro}</p>
        )}
      </div>
      {!!departments.length && (
        <section>
          <h2>Department</h2>
          <div className="folder-grid" role="radiogroup" aria-label="Department">
            {departments.map((d) => (
              <label key={d.id}>
                <input type="radio" name="department" checked={departmentId === d.id} disabled={saving} onChange={() => setDepartment(d.id)} />
                <span className="folder-shape" aria-hidden="true"><i /></span>
                <span>{d.name}</span>
              </label>
            ))}
          </div>
        </section>
      )}
      {!!clients.length && (
        <section>
          <h2>Clients <span>{clientIds.length ? clientIds.length + ' selected' : 'Optional'}</span></h2>
          {clients.length > 5 && <input type="search" className="field" placeholder="Find a client" aria-label="Find a client" value={search} onChange={(e) => setSearch(e.target.value)} />}
          <div className="folder-list" role="group" aria-label="Clients">
            {!shown.length && <p role="status">No clients match your search.</p>}
            {shown.map((c) => (
              <label key={c.id}>
                <input type="checkbox" checked={clientIds.includes(c.id)} disabled={saving} onChange={(e) => setClients(e.target.checked ? [...clientIds, c.id] : clientIds.filter((id) => id !== c.id))} />
                <span className="folder-shape" aria-hidden="true"><i /></span>
                <span>{c.name}{names.get(c.name)!.length > 1 && ' · ' + c.code}</span>
                <span className="folder-check" aria-hidden="true"><Icon name="check" size={14} /></span>
              </label>
            ))}
          </div>
        </section>
      )}
      {error && (
        <div className="folder-alert">
          <p role="alert">{error}</p>
          <Button kind="quiet" onClick={refresh}>{folders ? 'Refresh' : 'Try again'}</Button>
        </div>
      )}
      <div className="wl-actions">
        <Button kind="quiet" onClick={finish} disabled={saving}>{editing ? 'Cancel' : 'Later'}</Button>
        {folders && !empty && (
          <Button kind="primary" className="wl-continue" loading={saving} disabled={!!departments.length && !departmentId} onClick={() => void save()}>
            {editing ? 'Save' : 'Continue'}
          </Button>
        )}
      </div>
    </div>
  )
}
