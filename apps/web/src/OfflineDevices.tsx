import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Laptop } from 'lucide-react'
import type { SignedGrant } from '@pos-pro/sync-engine'
import { businessDate, endpoint, money, request, type WorkspaceScope } from './api'
import { browserDevice, createBrowserDevice, forgetOfflineGrant, prepareBrowser, replaceBrowserDevice, useOfflineGrant } from './offline'
import { useSaleSync } from './SaleSync'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Props = { token: string; scope: WorkspaceScope; userId: string }
type Device = { id: string; userId: string; label: string; registeredAt: string; approvedAt: string | null; revokedAt: string | null }
type Review = { clientId: string; reason: string; total: string; createdAt: string; resolution: string | null }

export default function OfflineDevices({ token, scope, userId }: Props) {
  const { business, warehouse } = scope
  const client = useQueryClient()
  const { rememberResolution } = useSaleSync()
  const [name, setName] = useState('')
  const [action, setAction] = useState<string>()
  const [status, setStatus] = useState('')
  const [error, setError] = useState<unknown>()
  const [revoke, setRevoke] = useState<Device>()
  const [review, setReview] = useState<Review>()
  const [reviewPage, setReviewPage] = useState(1)
  const manage = business.permissions.includes('settings.manage')
  const checkout = business.permissions.includes('sales.write')
  const offlineIncluded = business.checkoutAccess?.offline !== false
  const grant = useOfflineGrant(userId)
  const local = useQuery({ queryKey: ['offline-browser', userId], queryFn: async () => await browserDevice(userId) ?? null })
  const devices = useQuery({
    queryKey: ['offline-sync', business.id, 'devices'],
    queryFn: ({ signal }) => request<Device[]>(token, endpoint(business.id, 'offline-sync/devices'), { signal }),
  })
  const conflicts = useQuery({
    queryKey: ['offline-sync', business.id, 'conflicts', reviewPage],
    queryFn: ({ signal }) => request<Review[]>(token, endpoint(business.id, 'offline-sync/conflicts', { page: reviewPage }), { signal }),
    refetchInterval: 10_000,
  })
  const current = devices.data?.find((device) => device.id === local.data?.id)
  const authorized = current?.approvedAt && !current.revokedAt && grant?.scope.business.id === business.id ? grant : undefined

  async function run(key: string, work: () => Promise<void>) {
    if (action) return
    setAction(key)
    setError(undefined)
    setStatus('')
    try {
      await work()
      await client.invalidateQueries({ queryKey: ['offline-sync', business.id] })
    } catch (caught) {
      setError(caught)
    } finally {
      setAction(undefined)
    }
  }

  function setDevice(device: Device, approve: boolean) {
    void run(device.id, async () => {
      await request(token, endpoint(business.id, `offline-sync/devices/${device.id}`), { method: 'PUT', body: JSON.stringify({ approve }) })
      if (!approve && local.data?.id === device.id) await forgetOfflineGrant(userId)
      setRevoke(undefined)
      setStatus(approve ? 'Browser approved.' : 'Browser revoked.')
    })
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Laptop size={14} /> Settings <span>/</span> Checkout</p><h1>Offline devices</h1></div></div>
    <article className="card">
      <div className="card-heading"><div><h2>This browser</h2><p>Prepare a warehouse catalog for walk-in cash checkout during an interruption.</p></div></div>
      <div className="panel-notice space-y-3">
        {status && <p role="status">{status}</p>}
        {error ? <ErrorNotice error={error} /> : null}
        {!offlineIncluded && <p role="status">Offline checkout is unavailable with the current subscription.</p>}
        {local.isError && <ErrorNotice error={local.error} retry={() => void local.refetch()} />}
        {checkout && offlineIncluded && devices.isSuccess && local.isSuccess && !current && <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
          event.preventDefault()
          void run('register', async () => {
            const device = await createBrowserDevice(userId)
            await request(token, endpoint(business.id, 'offline-sync/devices'), { method: 'POST',
              body: JSON.stringify({ id: device.id, label: name, publicKey: device.publicKey }) })
            await local.refetch()
            setStatus('Browser registered.')
          })
        }}>
          <Field label="Browser name"><input required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></Field>
          <button type="submit" className="button button-primary" disabled={!!action || !name.trim()}>Register this browser</button>
        </form>}
        {current && <div className="flex flex-wrap items-center gap-3">
          <strong>{current.label}</strong><Status value={current.revokedAt ? 'Revoked' : current.approvedAt ? 'Approved' : 'Awaiting approval'} />
          {checkout && offlineIncluded && current.approvedAt && !current.revokedAt && <button type="button" className="button button-primary" disabled={!!action} onClick={() => {
            void run('prepare', async () => {
              const signed = await request<SignedGrant>(token, endpoint(business.id, 'offline-sync/prepare'), { method: 'POST',
                body: JSON.stringify({ deviceId: current.id, warehouseId: warehouse.id }) })
              await prepareBrowser(userId, signed)
              setStatus(`Offline checkout prepared for ${warehouse.name}.`)
            })
          }}>{action === 'prepare' ? 'Preparing…' : `Prepare ${warehouse.name}`}</button>}
          {checkout && offlineIncluded && current.revokedAt && <button className="button" type="button" disabled={!!action} onClick={() => {
            void run('replace', async () => { await replaceBrowserDevice(userId); await local.refetch() })
          }}>Set up replacement browser</button>}
        </div>}
        {authorized && <p>Saved warehouse {authorized.scope.warehouse.name} · {authorized.catalog.length} products · Expires {businessDate(authorized.expiresAt, business.timeZone)}</p>}
      </div>
    </article>
    <article className="card">
      <div className="card-heading"><h2>Registered browsers</h2></div>
      {devices.isPending && <Skeleton className="table-skeleton" />}
      {devices.isError && <div className="panel-notice"><ErrorNotice error={devices.error} retry={() => void devices.refetch()} /></div>}
      {devices.data?.length === 0 && <Empty title="No browsers registered" />}
      {!!devices.data?.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Browser</th><th scope="col">Registered</th><th scope="col">Status</th>{manage && <th scope="col">Action</th>}</tr></thead>
        <tbody>{devices.data.map((device) => <tr key={device.id}>
          <td>{device.label}{device.userId === userId && <small className="block">Your browser</small>}</td>
          <td>{businessDate(device.registeredAt, business.timeZone)}</td>
          <td><Status value={device.revokedAt ? 'Revoked' : device.approvedAt ? 'Approved' : 'Awaiting approval'} /></td>
          {manage && <td>{!device.revokedAt && (device.approvedAt
            ? <button type="button" className="text-button" disabled={!!action} onClick={() => setRevoke(device)}>Revoke</button>
            : <button type="button" className="text-button" disabled={!!action} onClick={() => setDevice(device, true)}>Approve</button>)}</td>}
        </tr>)}</tbody>
      </table></div>}
    </article>
    <article className="card">
      <div className="card-heading"><h2>Sale reconciliation</h2></div>
      {conflicts.isPending && <Skeleton className="table-skeleton" />}
      {conflicts.isError && <div className="panel-notice"><ErrorNotice error={conflicts.error} retry={() => void conflicts.refetch()} /></div>}
      {conflicts.data?.length === 0 && <Empty title="No sales requiring reconciliation" />}
      {!!conflicts.data?.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Command</th><th scope="col">Amount</th><th scope="col">Review reason</th><th scope="col">Resolution</th></tr></thead>
        <tbody>{conflicts.data.map((record) => <tr key={record.clientId}>
          <td>{record.clientId.slice(0, 8)}<small className="block">{businessDate(record.createdAt, business.timeZone)}</small></td>
          <td>{money(record.total, business.currency)}</td><td>{record.reason}</td>
          <td>{record.resolution ?? (manage ? <button type="button" className="text-button" onClick={() => setReview(record)}>Resolve review</button> : 'Needs review')}</td>
        </tr>)}</tbody>
      </table></div>}
      {(reviewPage > 1 || conflicts.data?.length === 20) && <div className="table-footer"><span>Page {reviewPage}</span><div>
        <button className="button button-sm" type="button" disabled={reviewPage === 1} onClick={() => setReviewPage(reviewPage - 1)}>Previous reviews</button>
        <button className="button button-sm" type="button" disabled={conflicts.data?.length !== 20} onClick={() => setReviewPage(reviewPage + 1)}>Next reviews</button>
      </div></div>}
    </article>
    {revoke && <Modal title="Revoke browser" description={`${revoke.label} will lose its server authorization for offline checkout.`}
      onClose={() => { if (!action) setRevoke(undefined) }}>
      {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
      <div className="modal-actions"><button type="button" className="button" disabled={!!action} onClick={() => setRevoke(undefined)}>Cancel</button>
        <button type="button" className="button button-danger-fill" disabled={!!action} onClick={() => setDevice(revoke, false)}>Revoke browser</button></div>
    </Modal>}
    {review && <ReviewForm record={review} busy={!!action} error={error} close={() => setReview(undefined)} save={(resolution) => {
      void run(review.clientId, async () => {
        await request(token, endpoint(business.id, `offline-sync/conflicts/${review.clientId}`), {
          method: 'PUT', body: JSON.stringify({ resolution }),
        })
        await rememberResolution(review.clientId, resolution)
        setReview(undefined)
        setStatus('Manager resolution recorded.')
      })
    }} />}
  </section>
}

function ReviewForm({ record, busy, error, close, save }: {
  record: Review; busy: boolean; error: unknown; close: () => void; save: (value: string) => void
}) {
  const [note, setNote] = useState('')
  return <Modal title="Resolve sale review" description={record.reason} onClose={() => { if (!busy) close() }}>
    <form onSubmit={(event) => { event.preventDefault(); if (note.trim()) save(note.trim()) }}>
      <div className="panel-notice space-y-3">
        {error ? <ErrorNotice error={error} /> : null}
        <p>Record how the customer payment and stock were handled. This keeps the original command in the review history.</p>
        <Field label="Resolution"><textarea required maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
      </div>
      <div className="modal-actions"><button type="button" className="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={busy || !note.trim()}>Record resolution</button></div>
    </form>
  </Modal>
}
