import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardList, Plus, RefreshCw } from 'lucide-react'
import { businessDate, endpoint, quantity, request, type WorkspaceScope } from './api'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Station = { id: string; name: string }
type Line = { productId: string; name: string; quantity: string }
type ActiveStatus = 'queued' | 'preparing' | 'ready'
type Ticket = {
  id: string; tableName: string; stationName: string; orderVersion: number; updatedAt: string
  status: ActiveStatus | 'served' | 'superseded' | 'canceled'; items: Line[]
  previous: { items: Line[]; stationName: string; tableName: string } | null
}
type Context = { token: string; scope: WorkspaceScope; online: boolean }
const kitchen = 'restaurant/kitchen'
const actions: Record<ActiveStatus, string> = { queued: 'Start preparing', preparing: 'Mark ready', ready: 'Mark served' }

function useStations({ token, scope, online }: Context) {
  return useQuery({
    queryKey: ['kitchen-stations', scope.business.id, scope.branch.id],
    queryFn: ({ signal }) => request<{ items: Station[] }>(token,
      endpoint(scope.business.id, `${kitchen}/stations`, { branchId: scope.branch.id }), { signal }),
    enabled: online,
  })
}

export function KitchenDispatch({ token, scope, online, orderId, version, updated }: Context & {
  orderId: string; version: number; updated: () => void
}) {
  const client = useQueryClient()
  const stations = useStations({ token, scope, online })
  const [stationId, setStationId] = useState('')
  const dispatch = useMutation({
    mutationFn: () => request(token, endpoint(scope.business.id, `${kitchen}/tickets`), {
      method: 'POST', body: JSON.stringify({ orderId, version, stationId }),
    }),
    onSuccess: () => {
      updated()
      void client.invalidateQueries({ queryKey: ['kitchen-board', scope.business.id] })
    },
  })
  if (!online) return null
  if (stations.isError) return <ErrorNotice error={stations.error} retry={() => void stations.refetch()} />
  if (stations.isPending) return <Skeleton className="table-skeleton" />
  if (!stations.data?.items.length) return <p>Set up a station in the Kitchen Board to dispatch this order.</p>
  return <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
    event.preventDefault()
    if (stationId && !dispatch.isPending) dispatch.mutate()
  }}>
    <Field label="Kitchen station"><select value={stationId} onChange={(event) => setStationId(event.target.value)} required disabled={dispatch.isPending}>
      <option value="">Choose a station</option>
      {stations.data.items.map((station) => <option key={station.id} value={station.id}>{station.name}</option>)}
    </select></Field>
    <button type="submit" className="button" disabled={!stationId || dispatch.isPending || dispatch.isSuccess}>Send to kitchen</button>
    {dispatch.isError && <ErrorNotice error={dispatch.error} />}
  </form>
}

function TicketItems({ ticket }: { ticket: Ticket }) {
  const previous = ticket.previous
  const prior = new Map(previous?.items.map((item) => [item.productId, item]))
  const current = new Map(ticket.items.map((item) => [item.productId, item]))
  const changes = [...current.values()].filter((item) => item.quantity !== prior.get(item.productId)?.quantity)
  const removed = [...prior.values()].filter((item) => !current.has(item.productId))
  return <>
    <ul>{ticket.items.map((item) => <li key={item.productId}>{quantity(item.quantity)} × {item.name}</li>)}</ul>
    {previous && <details className="mt-2">
      <summary>Changes from previous ticket</summary>
      {(previous.tableName !== ticket.tableName || previous.stationName !== ticket.stationName) &&
        <p>Previously routed to {previous.stationName} for {previous.tableName}.</p>}
      {changes.length === 0 && removed.length === 0 && <p>Quantities match the previous ticket.</p>}
      <ul>{changes.map((item) => <li key={item.productId}>{item.name} {quantity(prior.get(item.productId)?.quantity ?? '0')} → {quantity(item.quantity)}</li>)}
        {removed.map((item) => <li key={item.productId}>{item.name} removed ({quantity(item.quantity)})</li>)}</ul>
    </details>}
  </>
}

export default function KitchenBoard(props: Context) {
  const { token, scope, online } = props
  const { business, branch } = scope
  const client = useQueryClient()
  const canRead = business.permissions.includes('sales.read') || business.permissions.includes('sales.write')
  const canWrite = business.permissions.includes('sales.write')
  const [stationId, setStationId] = useState('')
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const stations = useStations(props)
  const tickets = useQuery({
    queryKey: ['kitchen-board', business.id, branch.id, stationId, page],
    queryFn: ({ signal }) => request<{ items: Ticket[]; hasMore: boolean }>(token,
      endpoint(business.id, `${kitchen}/tickets`, { branchId: branch.id, stationId, page }), { signal }),
    enabled: online && canRead,
    refetchInterval: 15_000,
  })
  const create = useMutation({
    mutationFn: (name: string) => request(token, endpoint(business.id, `${kitchen}/stations`), {
      method: 'POST', body: JSON.stringify({ branchId: branch.id, name }),
    }),
    onSuccess: () => {
      setAdding(false)
      void client.invalidateQueries({ queryKey: ['kitchen-stations', business.id] })
    },
  })
  const advance = useMutation({
    mutationFn: ({ id, expected }: { id: string; expected: ActiveStatus }) =>
      request(token, endpoint(business.id, `${kitchen}/tickets/${id}/advance`), { method: 'POST', body: JSON.stringify({ expected }) }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: ['kitchen-board', business.id] })
    },
  })
  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ClipboardList size={14} /> Sales <span>/</span> Transactions</p>
        <h1>Kitchen board</h1><p className="page-subtitle">{branch.name}</p></div>
      <div className="page-actions">
        {canRead && <button className="button" type="button" onClick={() => void tickets.refetch()} disabled={!online || tickets.isFetching}>
          <RefreshCw size={15} />Refresh tickets</button>}
        {business.permissions.includes('settings.manage') && <button className="button button-primary" type="button"
          onClick={() => { create.reset(); setAdding(true) }} disabled={!online}><Plus size={16} />Add station</button>}
      </div>
    </div>
    {!online && <p className="notice notice-error" role="status">Reconnect to update kitchen tickets.</p>}
    {stations.isError && <ErrorNotice error={stations.error} retry={() => void stations.refetch()} />}
    <article className="card">
      <div className="table-toolbar"><label className="select-control"><select aria-label="Filter by kitchen station"
        value={stationId} disabled={!canRead} onChange={(event) => { setStationId(event.target.value); setPage(1) }}>
        <option value="">All stations</option>
        {stations.data?.items.map((station) => <option key={station.id} value={station.id}>{station.name}</option>)}
      </select></label></div>
      {online && canRead && tickets.isPending && <Skeleton className="table-skeleton" />}
      {tickets.isError && <ErrorNotice error={tickets.error} retry={() => void tickets.refetch()} />}
      {advance.isError && <ErrorNotice error={advance.error} />}
      {tickets.data?.items.length === 0 && <Empty title="No kitchen tickets" />}
      {!!tickets.data?.items.length && <div className="table-scroll"><table className="data-table" aria-label="Kitchen tickets">
        <thead><tr><th scope="col">Table and station</th><th scope="col">Items</th><th scope="col">Status</th>
          <th scope="col">Updated</th><th scope="col">Actions</th></tr></thead>
        <tbody>{tickets.data.items.map((ticket) => {
          const expected = (ticket.status === 'queued' || ticket.status === 'preparing' || ticket.status === 'ready') ? ticket.status : null
          return <tr key={ticket.id}>
            <td><strong>{ticket.tableName}</strong><small className="block">{ticket.stationName} · Order revision {ticket.orderVersion}</small></td>
            <td><TicketItems ticket={ticket} /></td><td><Status value={ticket.status} /></td>
            <td>{businessDate(ticket.updatedAt, business.timeZone)}</td>
            <td>{canWrite && expected && <button type="button" className="button button-sm" disabled={!online || advance.isPending}
              onClick={() => advance.mutate({ id: ticket.id, expected })}>{actions[expected]}</button>}</td>
          </tr>
        })}</tbody>
      </table></div>}
      {(page > 1 || tickets.data?.hasMore) && <div className="table-footer"><span>Page {page}</span><div>
        <button type="button" className="button button-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <button type="button" className="button button-sm" disabled={!tickets.data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
      </div></div>}
    </article>
    {adding && <Modal title="Add kitchen station" description={branch.name} onClose={() => { if (!create.isPending) setAdding(false) }}>
      <form onSubmit={(event) => {
        event.preventDefault()
        const name = String(new FormData(event.currentTarget).get('station') ?? '').trim()
        if (name && !create.isPending) create.mutate(name)
      }}>
        <div className="panel-notice"><Field label="Station name"><input name="station" maxLength={120} required disabled={create.isPending} /></Field>
          {create.isError && <ErrorNotice error={create.error} />}</div>
        <div className="modal-actions"><button type="submit" className="button button-primary" disabled={create.isPending}>Save station</button></div>
      </form>
    </Modal>}
  </section>
}
