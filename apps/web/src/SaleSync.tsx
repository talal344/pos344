import { useQueryClient } from '@tanstack/react-query'
import { Outbox, type OutboxEntry, type OutboxScope, type SyncOutcome } from '@pos-pro/sync-engine'
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, businessDate, endpoint, request, type SaleDetail, type SaleWrite } from './api'
import { Empty, ErrorNotice, Modal, Status } from './ui'

const outbox = new Outbox<SaleWrite>()
const api = new URL(import.meta.env.VITE_API_URL || 'http://localhost:3000/api', window.location.href).href.replace(/\/$/, '')

type SaleSync = {
  submit: (sale: SaleWrite) => Promise<SyncOutcome<SaleDetail>>
  pending: number
  review: number
  syncing: boolean
  storageError: string
  entries: OutboxEntry<SaleWrite>[]
  lastAcceptedAt?: number
  syncNow: () => Promise<void>
}
const SaleSyncContext = createContext<SaleSync | null>(null)

// The provider owns one outbox subscription per authorized business, shared by checkout and the status bar.
export function useSaleSync() {
  const value = useContext(SaleSyncContext)
  if (!value) throw new Error('SaleSyncProvider is required.')
  return value
}

export function SaleSyncProvider({ token, userId, businessId, enabled, children }: {
  token: string
  userId: string
  businessId: string
  enabled: boolean
  children: ReactNode
}) {
  const scope = useMemo<OutboxScope>(() => ({ api, userId, businessId }), [userId, businessId])
  const [snapshot, setSnapshot] = useState<{ scope: OutboxScope; entries: OutboxEntry<SaleWrite>[]; lastAcceptedAt?: number }>()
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
      error: () => setStorageError('Pending sales could not be read from browser storage.'),
    })
    return () => subscriber.unsubscribe()
  }, [enabled, scope])

  const send = useCallback(async (sale: SaleWrite): Promise<SyncOutcome<SaleDetail>> => {
    if (!navigator.onLine) return { kind: 'retry', message: 'Saved on this device. Waiting for a connection.' }
    try {
      const receipt = await request<SaleDetail>(token, endpoint(businessId, 'sales'), {
        method: 'POST',
        body: JSON.stringify(sale),
        signal: AbortSignal.timeout(15_000),
      })
      if (!receipt?.id || !receipt.number || (receipt.customerId ?? undefined) !== sale.customerId || receipt.payment?.method !== 'cash' ||
          receipt.payment.amount !== sale.payment.amount.replace(/^(\d+)(?:\.(\d{1,2}))?$/, (_value, whole: string, cents: string | undefined) =>
            `${whole.replace(/^0+(?=\d)/, '')}.${(cents ?? '').padEnd(2, '0')}`)) {
        return { kind: 'retry', message: 'Waiting for a valid receipt from the business server.' }
      }
      return { kind: 'accepted', receipt }
    } catch (error) {
      if (error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)) {
        return { kind: 'review', message: error.message }
      }
      return { kind: 'retry', message: 'Saved on this device. Waiting for the business server.' }
    }
  }, [businessId, token])

  const refreshViews = useCallback(() => {
    for (const resource of ['dashboard', 'products', 'sales', 'sale-products']) {
      void query.invalidateQueries({ queryKey: [resource, businessId] })
    }
  }, [businessId, query])

  const submit = useCallback(async (sale: SaleWrite): Promise<SyncOutcome<SaleDetail>> => {
    if (!enabled) throw new Error('You do not have permission to complete a sale.')
    await outbox.enqueue(scope, sale)
    const outcome = await outbox.deliver(scope, sale.clientId, send, true)
    if (outcome?.kind === 'accepted') refreshViews()
    return outcome ?? { kind: 'retry', message: 'The sale is being checked for a receipt.' }
  }, [enabled, scope, send, refreshViews])

  const drain = useCallback(async (force = false) => {
    if (!enabled || !navigator.onLine || draining.current) return
    draining.current = true
    try {
      const entries = (await outbox.list(scope)).filter((entry) =>
        entry.state === 'pending' && (force || entry.retryAfter <= Date.now()))
      if (!entries.length) return
      setSyncing(true)
      for (const entry of entries) {
        const result = await outbox.deliver(scope, entry.command.clientId, send, force)
        if (result?.kind === 'accepted') refreshViews()
        if (result?.kind === 'retry') break
      }
    } catch {
      setStorageError('Pending sales could not be synchronized. Check browser storage and try again.')
    } finally {
      draining.current = false
      setSyncing(false)
    }
  }, [scope, enabled, send, refreshViews])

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
    submit, entries, syncing, storageError, lastAcceptedAt: current?.lastAcceptedAt,
    pending: entries.filter((entry) => entry.state === 'pending').length,
    review: entries.filter((entry) => entry.state === 'review').length,
    syncNow: () => drain(true),
  }}>{children}</SaleSyncContext.Provider>
}

export function SaleQueue({ open, onClose, timeZone }: {
  open: boolean
  onClose: () => void
  timeZone: string
}) {
  const { entries, pending, syncing, storageError, lastAcceptedAt, syncNow } = useSaleSync()
  if (!open) return null
  return <Modal title="Sale synchronization" description="Cash sales saved on this device are posted when the server accepts them." onClose={onClose}>
    <div className="panel-notice">
      {lastAcceptedAt && <p className="mb-2 text-sm">Last sale synchronized {businessDate(new Date(lastAcceptedAt).toISOString(), timeZone)}</p>}
      {storageError ? <ErrorNotice error={new Error(storageError)} /> : null}
      {entries.length ? <ul className="divide-y divide-slate-200 dark:divide-slate-800">
        {entries.map((entry) => <li key={entry.key} className="py-3">
          <div className="flex items-center justify-between gap-4">
            <strong>{businessDate(new Date(entry.createdAt).toISOString(), timeZone)}</strong>
            <Status value={entry.state === 'review' ? 'Needs review' : 'Pending'} />
          </div>
          <p className="text-sm">{entry.command.items.length} sale items · {entry.command.clientId.slice(0, 8)}</p>
          {entry.message && <p className="text-sm">{entry.message}</p>}
        </li>)}
      </ul> : <Empty title="No pending cash sales" />}
    </div>
    <div className="modal-actions">
      <button className="button" type="button" onClick={onClose}>Close</button>
      <button className="button button-primary" type="button" disabled={syncing || pending === 0} onClick={() => void syncNow()}>
        {syncing ? 'Synchronizing…' : 'Retry pending sales'}
      </button>
    </div>
  </Modal>
}
