import { useQueryClient } from '@tanstack/react-query'
import { DesktopOutbox, Outbox, type CheckoutOutbox, type OutboxScope, type OutboxSnapshot, type SyncOutcome } from '@pos-pro/sync-engine'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, apiScope, businessDate, endpoint, paymentLabels, request, salePayments, type SaleDetail, type SalePayment, type SaleWrite } from './api'
import { signOfflineSale, type OfflineGrant } from './offline'
import { Empty, ErrorNotice, Modal, Status } from './ui'
import { androidOutbox } from './android'

const browserOutbox = new Outbox<SaleWrite>()
const nativeBridge = window.posDesktop?.outbox ?? androidOutbox
const outbox: CheckoutOutbox<SaleWrite> = nativeBridge ? new DesktopOutbox(nativeBridge, browserOutbox) : browserOutbox

function normalizedAmount(value: string) {
  const [whole = '0', cents = ''] = value.split('.')
  return `${whole.replace(/^0+(?=\d)/, '')}.${cents.padEnd(2, '0')}`
}

function paymentSignature(payments: SalePayment[]) {
  return JSON.stringify(payments.map(({ method, amount, reference }) =>
    JSON.stringify([method, normalizedAmount(amount), reference?.trim()])).sort())
}

function paymentTotal(payments: SalePayment[]) {
  const minor = payments.reduce((sum, { amount }) => sum + BigInt(normalizedAmount(amount).replace('.', '')), 0n)
  return `${minor / 100n}.${String(minor % 100n).padStart(2, '0')}`
}

type SyncSnapshot = OutboxSnapshot<SaleWrite>

type SaleSync = SyncSnapshot & {
  submit: (sale: SaleWrite) => Promise<SyncOutcome<SaleDetail>>
  refreshViews: () => void
  rememberResolution: (clientId: string, resolution: string) => Promise<void>
  pending: number
  review: number
  syncing: boolean
  storageError: string
  syncNow: () => Promise<void>
  offlineGrant?: OfflineGrant
}
const SaleSyncContext = createContext<SaleSync | null>(null)

// The provider owns one outbox subscription per authorized business, shared by checkout and the status bar.
export function useSaleSync() {
  const value = useContext(SaleSyncContext)
  if (!value) throw new Error('SaleSyncProvider is required.')
  return value
}

export function SaleSyncProvider({ token, userId, businessId, enabled, offlineGrant, offlineOnly, children }: {
  token: string
  userId: string
  businessId: string
  enabled: boolean
  offlineGrant?: OfflineGrant
  offlineOnly?: boolean
  children: ReactNode
}) {
  const scope = useMemo<OutboxScope>(() => ({ api: apiScope, userId, businessId }), [userId, businessId])
  const [snapshot, setSnapshot] = useState<SyncSnapshot & { scope: OutboxScope }>()
  const [storageError, setStorageError] = useState('')
  const [syncing, setSyncing] = useState(false)
  const draining = useRef(false)
  const query = useQueryClient()

  useEffect(() => {
    if (!enabled) return
    const subscriber = outbox.observe(scope).subscribe({
      next: (summary) => {
        setSnapshot({ scope, ...summary })
        setStorageError('')
      },
      error: () => setStorageError('Pending sales could not be read from checkout storage.'),
    })
    return () => subscriber.unsubscribe()
  }, [enabled, scope])

  const send = useCallback(async (sale: SaleWrite): Promise<SyncOutcome<SaleDetail>> => {
    if (!token || !navigator.onLine) return { kind: 'retry', message: 'Saved on this device. Waiting for a connection.' }
    try {
      const receipt = await request<SaleDetail>(token, endpoint(businessId, 'sales'), {
        method: 'POST',
        body: JSON.stringify(sale),
        signal: AbortSignal.timeout(15_000),
      })
      const payments = salePayments(sale)
      if (!receipt?.id || !receipt.number || (receipt.customerId ?? undefined) !== sale.customerId ||
          paymentSignature(salePayments(receipt)) !== paymentSignature(payments) || receipt.total !== paymentTotal(payments) ||
          (receipt.taxRateBps ?? 0) !== (sale.taxRateBps ?? 0) ||
          (receipt.discount ?? '0.00') !== normalizedAmount(sale.discount ?? '0')) {
        return { kind: 'retry', message: 'Waiting for a valid receipt from the business server.' }
      }
      return { kind: 'accepted', receipt }
    } catch (error) {
      if (error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)) {
        if (error.code === 'TAX_RATE_CHANGED') void query.invalidateQueries({ queryKey: ['profile', userId] })
        return { kind: 'review', message: error.message }
      }
      return { kind: 'retry', message: 'Saved on this device. Waiting for the business server.' }
    }
  }, [businessId, query, token, userId])

  const refreshViews = useCallback(() => {
    for (const resource of ['dashboard', 'products', 'sales', 'sale-products', 'phase3', 'stock-workspace', 'accounting', 'cash-registers', 'receivables']) {
      void query.invalidateQueries({ queryKey: [resource, businessId] })
    }
  }, [businessId, query])

  const submit = useCallback(async (sale: SaleWrite): Promise<SyncOutcome<SaleDetail>> => {
    if (!enabled) throw new Error('You do not have permission to complete a sale.')
    if (offlineOnly && !offlineGrant) throw new Error('Reconnect to renew this browser’s offline authorization.')
    const existing = await outbox.get(scope, sale.clientId)
    const command = existing
      ? { ...sale, ...(existing.command.offline ? { offline: existing.command.offline } : {}) }
      : (!navigator.onLine || offlineOnly) && offlineGrant && !sale.customerId ? await signOfflineSale(offlineGrant, sale) : sale
    await outbox.enqueue(scope, command)
    const outcome = await outbox.deliver(scope, sale.clientId, send, true)
    if (outcome?.kind === 'accepted') refreshViews()
    return outcome ?? { kind: 'retry', message: 'The sale is being checked for a receipt.' }
  }, [enabled, offlineGrant, offlineOnly, scope, send, refreshViews])

  const rememberResolution = useCallback(async (clientId: string, resolution: string) => {
    try { await outbox.recordReviewCheck(scope, clientId, resolution) }
    catch { setStorageError('The manager resolution could not be saved on this device. It will be checked again when sales synchronize.') }
  }, [scope])

  const drain = useCallback(async (force = false) => {
    if (!enabled || !token || !navigator.onLine || draining.current) return
    draining.current = true
    try {
      const entries = await outbox.list(scope)
      const pendingEntries = entries.filter((entry) => entry.state === 'pending' && (force || entry.retryAfter <= Date.now()))
      if (pendingEntries.length) setSyncing(true)
      for (const entry of pendingEntries) {
        const result = await outbox.deliver(scope, entry.command.clientId, send, force)
        if (result?.kind === 'accepted') refreshViews()
        if (result?.kind === 'retry') break
      }
      const reviews = (await outbox.list(scope))
        .filter((entry) => entry.state === 'review' && (entry.reviewAfter ?? 0) <= Date.now())
        .sort((left, right) => (left.reviewAfter ?? 0) - (right.reviewAfter ?? 0)).slice(0, 10)
      if (reviews.length) {
        const path = endpoint(businessId, 'offline-sync/conflicts')
        for (const entry of reviews) {
          const body = { clientId: entry.command.clientId, reason: (entry.message || 'Sale needs review.').slice(0, 500),
            total: paymentTotal(salePayments(entry.command)) }
          try {
            await request(token, path, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(5000) })
            const [review] = await request<Array<{ resolution: string | null }>>(token, endpoint(businessId, 'offline-sync/conflicts', { clientId: body.clientId }),
              { signal: AbortSignal.timeout(5000) })
            await outbox.recordReviewCheck(scope, body.clientId, review?.resolution)
          } catch {
            // Retain the original local review and retry reporting on the next connection.
            await outbox.recordReviewCheck(scope, body.clientId)
            break
          }
        }
      }
    } catch {
      setStorageError('Pending sales could not be synchronized. Check checkout storage and try again.')
    } finally {
      draining.current = false
      setSyncing(false)
    }
  }, [businessId, scope, enabled, send, refreshViews, token])

  useEffect(() => {
    if (!enabled) return
    const reconnect = () => { void drain(true) }
    const timer = window.setInterval(() => { void drain() }, 10_000)
    window.addEventListener('online', reconnect)
    reconnect()
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', reconnect)
    }
  }, [enabled, drain])

  const current = enabled && snapshot?.scope === scope ? snapshot : undefined
  const entries = current?.entries ?? []
  return <SaleSyncContext.Provider value={{
    submit, refreshViews, rememberResolution, entries, syncing, storageError, offlineGrant, lastAcceptedAt: current?.lastAcceptedAt,
    receipts: current?.receipts ?? [],
    pending: entries.filter((entry) => entry.state === 'pending').length,
    review: entries.filter((entry) => entry.state === 'review').length,
    syncNow: () => drain(true),
  }}>{children}</SaleSyncContext.Provider>
}

export function SaleQueue({ onClose, timeZone, online, onReceipt }: {
  onClose: () => void
  timeZone: string
  online: boolean
  onReceipt?: (id: string) => void
}) {
  const { entries, receipts, pending, syncing, storageError, lastAcceptedAt, syncNow } = useSaleSync()
  return <Modal title="Sale synchronization" description="Sales saved on this device are posted when the server accepts them." onClose={onClose}>
    <div className="panel-notice">
      {lastAcceptedAt && <p className="mb-2 text-sm">Last sale synchronized {businessDate(new Date(lastAcceptedAt).toISOString(), timeZone)}</p>}
      {storageError ? <ErrorNotice error={new Error(storageError)} /> : null}
      {entries.length ? <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {entries.map((entry) => <li key={entry.key} className="py-3">
          <div className="flex items-center justify-between gap-4">
            <strong>{businessDate(new Date(entry.createdAt).toISOString(), timeZone)}</strong>
            <Status value={entry.state === 'review' ? 'Needs review' : entry.state === 'resolved' ? 'Resolved' : 'Pending'} />
          </div>
          <p className="text-sm">{entry.command.items.length} sale items · {entry.command.clientId.slice(0, 8)}</p>
          <p className="text-sm">{salePayments(entry.command).map(({ method, reference }) =>
            reference ? `${paymentLabels[method]} · ${reference}` : paymentLabels[method]).join(', ')}</p>
          {entry.message && <p className="text-sm">{entry.message}</p>}
          {entry.resolution && <p className="text-sm"><strong>Manager resolution</strong> {entry.resolution}</p>}
        </li>)}
      </ul> : <Empty title="No pending sales" />}
      {onReceipt && receipts.length > 0 && <section className="mt-4" aria-label="Recently synchronized receipts">
        <h3 className="font-semibold">Recently synchronized receipts</h3>
        {!online && <p className="text-sm">Reconnect to open a receipt.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {receipts.map(({ id, number, acceptedAt }) => <li key={id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <button className="button button-sm" type="button" disabled={!online} onClick={() => onReceipt(id)}>View receipt {number}</button>
            <time className="text-sm" dateTime={new Date(acceptedAt).toISOString()}>{businessDate(new Date(acceptedAt).toISOString(), timeZone)}</time>
          </li>)}
        </ul>
      </section>}
    </div>
    <div className="modal-actions">
      <button className="button" type="button" onClick={onClose}>Close</button>
      <button className="button button-primary" type="button" disabled={!online || syncing || pending === 0} onClick={() => void syncNow()}>
        {syncing ? 'Synchronizing…' : 'Retry pending sales'}
      </button>
    </div>
  </Modal>
}
