import { useEffect, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Layers3, Pencil, Plus, Search } from 'lucide-react'
import { ApiError, endpoint, request, type Catalog, type CatalogEntry, type CatalogKind } from './api'
import { tabLabel } from './navigation'
import { useCatalog } from './Products'
import { Empty, ErrorNotice, Field, Skeleton } from './ui'

const singular = { categories: 'category', brands: 'brand', units: 'unit' } as const
type Draft = { entry: CatalogEntry | null; name: string; abbreviation: string }

export default function CatalogSettings({ token, businessId, kind, editable, onDirty }: {
  token: string
  businessId: string
  kind: CatalogKind
  editable: boolean
  onDirty: (dirty: boolean) => void
}) {
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)
  const catalog = useCatalog(token, businessId)
  const queryClient = useQueryClient()
  const name = singular[kind]
  const title = tabLabel(kind)
  const isUnit = kind === 'units'
  const filter = query.trim().toLowerCase()
  const entries = catalog.data?.[kind].filter((entry) =>
    entry.name.toLowerCase().includes(filter) || entry.abbreviation?.toLowerCase().includes(filter))
  const dirty = !!draft && (draft.name !== (draft.entry?.name ?? '') ||
    draft.abbreviation !== (draft.entry?.abbreviation ?? ''))

  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  function edit(entry: CatalogEntry | null) {
    setError(null)
    setDraft({ entry, name: entry?.name ?? '', abbreviation: entry?.abbreviation ?? '' })
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || !dirty || !editable || saving) return
    setSaving(true)
    setError(null)
    const record = draft.entry
    try {
      const saved = await request<CatalogEntry>(token, endpoint(businessId, `catalog/${kind}${record ? '/' + record.id : ''}`), {
        method: record ? 'PATCH' : 'POST',
        body: JSON.stringify({
          name: draft.name.trim(),
          ...(isUnit ? { abbreviation: draft.abbreviation.trim() } : {}),
          ...(record ? { version: record.version } : {}),
        }),
      })
      queryClient.setQueryData<Catalog>(['catalog', businessId], (current) => current && {
        ...current,
        [kind]: [...current[kind].filter((entry) => entry.id !== saved.id), saved].sort((left, right) => left.name.localeCompare(right.name)),
      })
      void queryClient.invalidateQueries({ queryKey: ['catalog', businessId] })
      setDraft(null)
    } catch (caught) {
      setError(caught)
      if (caught instanceof ApiError && caught.code === 'STALE_VERSION') {
        void queryClient.invalidateQueries({ queryKey: ['catalog', businessId] })
      }
    } finally {
      setSaving(false)
    }
  }

  return <section className="page">
    <div className="page-heading">
      <div>
        <p className="breadcrumb"><Layers3 size={14} /> Products <span>/</span> Product catalog</p>
        <h1>{title}</h1>
      </div>
      {editable && <button type="button" className="button button-primary" disabled={!!draft} onClick={() => edit(null)}>
        <Plus size={16} /> Add {name}
      </button>}
    </div>
    {draft && <article className="card">
      <div className="card-heading"><h2>{draft.entry ? 'Edit' : 'Add'} {name}</h2></div>
      <form onSubmit={(event) => void save(event)}>
        {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
        <fieldset className="form-grid editor-form" disabled={saving}>
          <Field label={`${name[0]?.toUpperCase()}${name.slice(1)} name`}>
            <input autoFocus required maxLength={120} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </Field>
          {isUnit && <Field label="Abbreviation">
            <input required maxLength={16} value={draft.abbreviation} onChange={(event) => setDraft({ ...draft, abbreviation: event.target.value })} />
          </Field>}
        </fieldset>
        <div className="editor-actions">
          <button type="button" className="button" disabled={saving} onClick={() => setDraft(null)}>Cancel</button>
          <button type="submit" className="button button-primary" disabled={saving || !dirty || !draft.name.trim() || (isUnit && !draft.abbreviation.trim())}>
            {saving ? 'Saving…' : `Save ${name}`}
          </button>
        </div>
      </form>
    </article>}
    <article className="card catalog-card">
      <div className="table-toolbar">
        <label className="search-control"><Search size={16} /><input type="search" aria-label={`Search ${title.toLowerCase()}`}
          value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${title.toLowerCase()}`} /></label>
      </div>
      {catalog.isPending && <Skeleton className="table-skeleton" />}
      {catalog.isError && <div className="panel-notice"><ErrorNotice error={catalog.error} retry={() => void catalog.refetch()} /></div>}
      {entries?.length === 0 && <Empty title={`No ${title.toLowerCase()} found`} />}
      {!!entries?.length && <div className="table-scroll">
        <table className="data-table">
          <thead><tr><th scope="col">Name</th>{isUnit && <th scope="col">Abbreviation</th>}{editable && <th scope="col">Actions</th>}</tr></thead>
          <tbody>{entries.map((entry) => <tr key={entry.id}>
            <td className="table-primary">{entry.name}</td>{isUnit && <td>{entry.abbreviation}</td>}
            {editable && <td><button type="button" className="button button-sm" disabled={!!draft} onClick={() => edit(entry)}
              aria-label={`Edit ${entry.name}`}><Pencil size={14} /> Edit</button></td>}
          </tr>)}</tbody>
        </table>
      </div>}
    </article>
  </section>
}
