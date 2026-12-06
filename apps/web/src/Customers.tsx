import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ChevronLeft, ChevronRight, Plus, Search, Users } from 'lucide-react'
import { ApiError, endpoint, quantity, request, type Customer, type Page, type WorkspaceScope } from './api'
import { SaleRecords } from './Sales'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

const pageSize = 20

export function Customers({ token, businessId, open, add }: {
  token: string; businessId: string; open: (id: string) => void; add?: () => void
}) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('active')
  const [page, setPage] = useState(1)
  const customers = useQuery({
    queryKey: ['customers', businessId, 'directory', query.trim(), status, page],
    queryFn: ({ signal }) => request<Page<Customer>>(token, endpoint(businessId, 'customers', {
      q: query.trim(), status, page, limit: pageSize,
    }), { signal }),
  })
  const totalPages = Math.max(1, Math.ceil((customers.data?.total ?? 0) / pageSize))

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><Users size={14} /> Contacts <span>/</span> Customers</p><h1>All customers</h1></div>
      {add && <button className="button button-primary" type="button" onClick={add}><Plus size={16} /> Add customer</button>}
    </div>
    <article className="card">
      <div className="table-toolbar">
        <label className="search-control"><Search size={16} /><input type="search" aria-label="Search customers"
          placeholder="Search by name, phone, or email" maxLength={120} value={query}
          onChange={(event) => { setQuery(event.target.value); setPage(1) }} /></label>
        <select aria-label="Filter customer status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
          <option value="active">Active</option><option value="archived">Archived</option><option value="all">All statuses</option>
        </select>
      </div>
      {customers.isPending && <Skeleton className="table-skeleton" />}
      {customers.isError && <div className="panel-notice"><ErrorNotice error={customers.error} retry={() => void customers.refetch()} /></div>}
      {customers.data?.items.length === 0 && <Empty title="No customers found" />}
      {!!customers.data?.items.length && <div className="table-scroll">
        <table className="data-table"><thead><tr><th scope="col">Customer</th><th scope="col">Phone</th><th scope="col">Email</th><th scope="col">Status</th></tr></thead>
          <tbody>{customers.data.items.map((customer) => <tr key={customer.id}>
            <td><button className="table-title-button" type="button" onClick={() => open(customer.id)}>{customer.name}</button></td>
            <td>{customer.phone ?? '—'}</td><td>{customer.email ?? '—'}</td><td><Status value={customer.status} /></td>
          </tr>)}</tbody>
        </table></div>}
      {customers.data && <div className="table-footer">
        <span>{quantity(customers.data.total)} {customers.data.total === 1 ? 'customer' : 'customers'}</span>
        <div>
          <button className="icon-button" aria-label="Previous customer page" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button>
          <span>Page {page} of {totalPages}</span>
          <button className="icon-button" aria-label="Next customer page" type="button" disabled={page >= totalPages} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button>
        </div>
      </div>}
    </article>
  </section>
}

type EditorProps = {
  token: string
  scope: WorkspaceScope
  customerId?: string
  onSave: (customer: Customer) => void
  onDirty: (dirty: boolean) => void
}

export function CustomerEditor(props: EditorProps) {
  const { token, scope, customerId } = props
  const customer = useQuery({
    queryKey: ['customer', scope.business.id, customerId],
    queryFn: ({ signal }) => request<Customer>(token, endpoint(scope.business.id, `customers/${customerId}`), { signal }),
    enabled: !!customerId,
  })
  if (customerId && !customer.data) {
    return <section className="page">{customer.isError
      ? <ErrorNotice error={customer.error} retry={() => void customer.refetch()} />
      : <Skeleton className="table-skeleton" />}</section>
  }
  return <CustomerForm {...props} initial={customer.data} />
}

function formValues(customer?: Customer) {
  return {
    name: customer?.name ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    address: customer?.address ?? '',
    taxNumber: customer?.taxNumber ?? '',
    notes: customer?.notes ?? '',
  }
}

function CustomerForm({ token, scope, initial, onSave, onDirty }: EditorProps & { initial?: Customer }) {
  const { business } = scope
  const query = useQueryClient()
  const [draft, setDraft] = useState(() => formValues(initial))
  const [version, setVersion] = useState(initial?.version)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [archive, setArchive] = useState(false)
  const canWrite = business.permissions.includes('customers.write')
  const editable = canWrite && initial?.status !== 'archived'
  const dirty = editable && JSON.stringify(draft) !== JSON.stringify(formValues(initial))
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  function field(key: keyof typeof draft, value: string) {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  function storeCustomer(customer: Customer) {
    query.setQueryData(['customer', business.id, customer.id], customer)
    void query.invalidateQueries({ queryKey: ['customers', business.id] })
    setDraft(formValues(customer))
    setVersion(customer.version)
    onSave(customer)
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editable || !dirty || busy) return
    const values = Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.trim() || null]))
    setBusy(true)
    setError(null)
    try {
      const record = await request<Customer>(token, endpoint(business.id, initial ? `customers/${initial.id}` : 'customers'), {
        method: initial ? 'PUT' : 'POST',
        body: JSON.stringify(initial ? { ...values, version } : values),
      })
      storeCustomer(record)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  async function archiveCustomer() {
    if (!initial || !editable || busy) return
    setBusy(true)
    setError(null)
    try {
      const record = await request<Customer>(token, endpoint(business.id, `customers/${initial.id}`, { version }), { method: 'DELETE' })
      storeCustomer(record)
      setArchive(false)
    } catch (caught) {
      setError(caught)
      setArchive(false)
    } finally {
      setBusy(false)
    }
  }

  async function loadLatest() {
    if (!initial || busy) return
    setBusy(true)
    try {
      storeCustomer(await request<Customer>(token, endpoint(business.id, `customers/${initial.id}`)))
      setError(null)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><Users size={14} /> Contacts <span>/</span> Customers</p><h1>{initial?.name ?? 'Add customer'}</h1></div>
      {initial && <Status value={initial.status} />}
    </div>
    <article className="card">
      <div className="card-heading"><h2>Contact details</h2></div>
      {error ? <div className="panel-notice">
        <ErrorNotice error={error} />
        {error instanceof ApiError && ['STALE_VERSION', 'ARCHIVED_CUSTOMER'].includes(error.code) &&
          <button type="button" className="button button-sm mt-2" disabled={busy} onClick={() => void loadLatest()}>
            Discard changes and reload
          </button>}
      </div> : null}
      <form onSubmit={(event) => void save(event)}>
        <fieldset className="form-grid editor-form" disabled={busy || !editable}>
          <Field label="Customer name"><input required maxLength={120} value={draft.name} onChange={(event) => field('name', event.target.value)} /></Field>
          <Field label="Phone"><input type="tel" maxLength={40} value={draft.phone} onChange={(event) => field('phone', event.target.value)} /></Field>
          <Field label="Email"><input type="email" maxLength={254} value={draft.email} onChange={(event) => field('email', event.target.value)} /></Field>
          {canWrite && <>
            <Field label="Tax number"><input maxLength={120} value={draft.taxNumber} onChange={(event) => field('taxNumber', event.target.value)} /></Field>
            <Field label="Address" wide><input maxLength={500} value={draft.address} onChange={(event) => field('address', event.target.value)} /></Field>
            <Field label="Notes" wide><textarea rows={3} maxLength={2000} value={draft.notes} onChange={(event) => field('notes', event.target.value)} /></Field>
          </>}
        </fieldset>
        {editable && <div className="editor-actions">
          {initial && <button type="button" className="button button-danger" disabled={busy} onClick={() => setArchive(true)}><Archive size={16} /> Archive customer</button>}
          <button type="submit" className="button button-primary" disabled={!dirty || !draft.name.trim() || busy}>Save customer</button>
        </div>}
      </form>
    </article>
    {initial && business.permissions.includes('sales.read') && <SaleRecords token={token} scope={scope} customerId={initial.id} />}
    {archive && <Modal title="Archive customer" description="The customer’s purchase history and existing receipts will remain available."
      onClose={() => { if (!busy) setArchive(false) }}>
      <div className="modal-actions"><button type="button" className="button" disabled={busy} onClick={() => setArchive(false)}>Cancel</button>
        <button type="button" className="button button-danger-fill" disabled={busy} onClick={() => void archiveCustomer()}>Archive customer</button></div>
    </Modal>}
  </section>
}
