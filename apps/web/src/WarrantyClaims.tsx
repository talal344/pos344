import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Search, ShieldCheck } from 'lucide-react'
import { businessDate, endpoint, request, type WorkspaceScope } from './api'
import { useCommandId } from './InventoryCommon'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Context = { token: string; scope: WorkspaceScope }
type Device = { saleId: string; sku: string; serial: string; productName: string; receiptNumber: string }
type ClaimStatus = 'received' | 'in_repair' | 'resolved' | 'rejected'
type Claim = Device & { id: string; status: ClaimStatus; updatedAt: string; version: number }
type ClaimDetail = Claim & { events: Array<{ version: number; status: ClaimStatus; note: string; createdAt: string }> }
const path = 'electronics/claims'
const options = { in_repair: 'In repair', resolved: 'Resolved', rejected: 'Rejected' } as const
type Transition = keyof typeof options

export function OpenWarrantyClaim({ token, scope, device, close, saved }: Context & {
  device: Device; close: () => void; saved: () => void
}) {
  const client = useQueryClient()
  const commandId = useCommandId()
  const [reason, setReason] = useState('')
  const { business } = scope
  const save = useMutation({
    mutationFn: () => {
      const body = { saleId: device.saleId, sku: device.sku, serial: device.serial, reason: reason.trim() }
      return request(token, endpoint(business.id, path), { method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }) })
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['warranty-claims', business.id] })
      saved()
    },
  })
  return <Modal title="Open warranty claim" description={`${device.productName} · Serial ${device.serial} · ${device.receiptNumber}`}
    onClose={close} closeDisabled={save.isPending}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (reason.trim() && !save.isPending) save.mutate()
    }}>
      <div className="panel-notice">
        <Field label="Reported problem"><textarea value={reason} onChange={(event) => setReason(event.target.value)}
          required rows={4} maxLength={500} disabled={save.isPending} /></Field>
        {save.isError && <ErrorNotice error={save.error} />}
      </div>
      <div className="modal-actions">
        <button className="button" type="button" disabled={save.isPending} onClick={close}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={save.isPending || !reason.trim()}>Record claim</button>
      </div>
    </form>
  </Modal>
}

function ClaimHistory({ token, scope, id, close }: Context & { id: string; close: () => void }) {
  const { business } = scope
  const client = useQueryClient()
  const [next, setNext] = useState<Transition | ''>('')
  const [note, setNote] = useState('')
  const key = ['warranty-claims', business.id, 'history', id]
  const claim = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => request<ClaimDetail>(token, endpoint(business.id, `${path}/${id}`), { signal }),
  })
  const change = useMutation({
    mutationFn: (body: { version: number; status: Transition; note: string }) => request(token,
      endpoint(business.id, `${path}/${id}/status`), { method: 'POST', body: JSON.stringify(body) }),
    onSettled: () => { void client.invalidateQueries({ queryKey: ['warranty-claims', business.id] }) },
    onSuccess: () => { setNext(''); setNote('') },
  })
  const data = claim.data
  const editable = business.permissions.includes('sales.write') && (data?.status === 'received' || data?.status === 'in_repair')
  return <Modal title="Warranty claim history" description={data ? `${data.productName} · Serial ${data.serial} · ${data.receiptNumber}` : 'Service history'}
    onClose={close} closeDisabled={change.isPending}>
    <div className="panel-notice">
      {claim.isPending && <Skeleton className="table-skeleton" />}
      {claim.isError && <ErrorNotice error={claim.error} retry={() => void claim.refetch()} />}
      {data && <ol className="space-y-3">{data.events.map((event) => <li key={event.version}>
        <div className="page-actions flex-wrap"><Status value={event.status} />
          <small>{businessDate(event.createdAt, business.timeZone)}</small></div>
        <p className="whitespace-pre-wrap break-words">{event.note}</p>
      </li>)}</ol>}
    </div>
    {editable && data && <form onSubmit={(event) => {
      event.preventDefault()
      if (next && note.trim() && !change.isPending) change.mutate({ version: data.version, status: next, note: note.trim() })
    }}>
      <div className="panel-notice">
        {change.isError && <ErrorNotice error={change.error} />}
        <Field label="Next status"><select value={next} onChange={(event) => setNext(event.target.value as Transition | '')}
          disabled={change.isPending} required>
          <option value="">Choose a status</option>
          {Object.entries(options).filter(([value]) => data.status === 'received' || value !== 'in_repair')
            .map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select></Field>
        <Field label="Service note"><textarea rows={3} maxLength={500} required value={note} disabled={change.isPending}
          onChange={(event) => setNote(event.target.value)} /></Field>
      </div>
      <div className="modal-actions">
        <button type="submit" className="button button-primary" disabled={!next || !note.trim() || change.isPending}>Save update</button>
      </div>
    </form>}
  </Modal>
}

export default function WarrantyClaims(props: Context) {
  const { scope: { business }, token } = props
  const [input, setInput] = useState('')
  const [search, setSearch] = useState('')
  const [state, setState] = useState('open')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string>()
  const claims = useQuery({
    queryKey: ['warranty-claims', business.id, search, state, page],
    queryFn: ({ signal }) => request<{ items: Claim[]; hasMore: boolean }>(token,
      endpoint(business.id, path, { q: search, state, page }), { signal }),
  })
  function find(event: FormEvent) {
    event.preventDefault()
    if (page === 1 && search === input.trim()) void claims.refetch()
    else { setSearch(input.trim()); setPage(1) }
  }
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ShieldCheck size={14} /> Sales <span>/</span> Transactions</p>
      <h1>Warranty claims</h1></div></div>
    <article className="card">
      <form className="table-toolbar" onSubmit={find}>
        <label className="search-control"><Search size={16} /><input type="search" aria-label="Find warranty claims" placeholder="Serial or receipt number"
          value={input} maxLength={80} onChange={(event) => setInput(event.target.value)} /></label>
        <label className="select-control"><select aria-label="Claim status" value={state}
          onChange={(event) => { setState(event.target.value); setPage(1) }}>
          <option value="open">Open claims</option><option value="resolved">Resolved claims</option>
          <option value="rejected">Rejected claims</option><option value="all">All claims</option>
        </select></label>
        <button className="button" type="submit" disabled={claims.isFetching}>Search claims</button>
      </form>
      {claims.isPending && <Skeleton className="table-skeleton" />}
      {claims.isError && <ErrorNotice error={claims.error} retry={() => void claims.refetch()} />}
      {claims.data?.items.length === 0 && <Empty title="No warranty claims found" description="Start claims from an active serial warranty." />}
      {!!claims.data?.items.length && <div className="table-scroll"><table className="data-table" aria-label="Warranty claims">
        <thead><tr><th scope="col">Product</th><th scope="col">Serial</th><th scope="col">Receipt</th><th scope="col">Status</th>
          <th scope="col">Last update</th><th scope="col">Actions</th></tr></thead>
        <tbody>{claims.data.items.map((claim) => <tr key={claim.id}>
          <td><strong>{claim.productName}</strong><small className="block">{claim.sku}</small></td><td>{claim.serial}</td>
          <td>{claim.receiptNumber}</td><td><Status value={claim.status} /></td>
          <td>{businessDate(claim.updatedAt, business.timeZone)}</td>
          <td><button type="button" className="button button-sm" onClick={() => setSelected(claim.id)}>View claim</button></td>
        </tr>)}</tbody>
      </table></div>}
      {(page > 1 || claims.data?.hasMore) && <div className="table-footer"><span>Page {page}</span><div>
        <button type="button" className="button button-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <button type="button" className="button button-sm" disabled={!claims.data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
      </div></div>}
    </article>
    {selected && <ClaimHistory {...props} id={selected} close={() => setSelected(undefined)} />}
  </section>
}
