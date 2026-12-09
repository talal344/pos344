import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { ApiError, businessDate, endpoint, money, request, type Page, type WorkspaceScope } from './api'
import { decimalCost, TablePage, useCommandId } from './InventoryCommon'
import { ErrorNotice, Field, Modal, Skeleton } from './ui'

type Balance = { opening: string | null; received: string | null; issued: string | null; expected: string | null }
type Current = Balance & { revision: string; openingCountId: string | null; openedAt: string | null }
type Count = Balance & { id: string; previousCountId: string | null; counted: string; variance: string | null;
  reason: string | null; createdAt: string }
type Movement = { id: string; direction: 'in' | 'out'; amount: string; drawer: string; reason: string;
  createdAt: string; reversesId: string | null }
type Context = { token: string; scope: WorkspaceScope }

const reservePath = ({ branch }: WorkspaceScope) => `cash-reserves/${branch.id}`
const countPattern = new RegExp(`^${decimalCost}$`)

export default function CashReserve({ token, scope }: Context) {
  const { business, branch } = scope
  const [page, setPage] = useState(1)
  const [counting, setCounting] = useState<Current>()
  const [viewing, setViewing] = useState<string>()
  const [saved, setSaved] = useState('')
  const result = useQuery({
    queryKey: ['cash-reserve', business.id, branch.id, 'counts', page],
    queryFn: ({ signal }) => request<Page<Count> & { current: Current }>(token,
      endpoint(business.id, reservePath(scope), { page }), { signal }),
  })
  const current = result.isSuccess ? result.data.current : undefined
  const canCount = business.permissions.includes('accounting.write')
  const format = (value: string | null) => value === null ? '—' : money(value, business.currency)

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounts <span>/</span> Controls</p>
        <h1>Cash reserve reconciliation</h1><p className="page-subtitle">{branch.name}</p></div>
      {canCount && current && <button type="button" className="button button-primary" onClick={() => {
        setSaved('')
        setCounting(current)
      }}>{current.openingCountId ? 'Record reserve count' : 'Record opening cash'}</button>}
    </div>
    {saved && <p className="notice" role="status">{saved}</p>}
    {result.isPending && <Skeleton className="table-skeleton" />}
    {current && <article className="card">
      <div className="card-heading"><div><h2>Current reserve</h2>
        {current.openedAt && <p>Since {businessDate(current.openedAt, business.timeZone)}</p>}</div>
        {current.openingCountId && <button type="button" className="button"
          onClick={() => setViewing(current.openingCountId ?? undefined)}>View drawer movements</button>}
      </div>
      <div className="panel-notice">
        {current.openingCountId ? <dl className="flex flex-wrap gap-6" aria-label="Current reserve balances">
          <div><dt>Opening cash</dt><dd className="font-semibold">{format(current.opening)}</dd></div>
          <div><dt>Received from drawers</dt><dd className="font-semibold">{format(current.received)}</dd></div>
          <div><dt>Issued to drawers</dt><dd className="font-semibold">{format(current.issued)}</dd></div>
          <div><dt>Expected reserve cash</dt><dd className="font-semibold">{format(current.expected)}</dd></div>
        </dl> : <p>The first physical count sets the branch reserve’s opening cash.</p>}
      </div>
    </article>}
    {!result.isPending && <article className="card">
      <div className="card-heading"><h2>Reserve count history</h2></div>
      <TablePage data={result.data} loading={result.isPending} error={result.error} retry={() => void result.refetch()}
        page={page} setPage={setPage} headers={['Count date', 'Opening cash', 'Received', 'Issued', 'Expected', 'Counted', 'Variance', 'Reason', 'Movements']}
        render={result.data?.items.map((count) => <tr key={count.id}>
          <td>{businessDate(count.createdAt, business.timeZone)}{!count.previousCountId && <small className="block">Opening count</small>}</td>
          {[count.opening, count.received, count.issued, count.expected, count.counted, count.variance].map((amount, index) =>
            <td className="numeric" key={index}>{format(amount)}</td>)}
          <td>{count.reason ?? '—'}</td><td>{count.previousCountId ? <button type="button" className="text-button"
            onClick={() => setViewing(count.previousCountId ?? undefined)}>View movements</button> : '—'}</td>
        </tr>)} />
    </article>}
    {counting && <CountDialog token={token} scope={scope} current={counting} close={() => setCounting(undefined)}
      refresh={() => { setCounting(undefined); void result.refetch() }} onSaved={() => {
        setPage(1)
        setSaved(counting.openingCountId ? 'Reserve count recorded.' : 'Opening cash recorded.')
        setCounting(undefined)
      }} />}
    {viewing && <MovementsDialog token={token} scope={scope} opening={viewing} close={() => setViewing(undefined)} />}
  </section>
}

function CountDialog({ token, scope, current, close, refresh, onSaved }: Context & {
  current: Current; close: () => void; refresh: () => void; onSaved: () => void
}) {
  const { business, branch } = scope
  const client = useQueryClient()
  const commandId = useCommandId()
  const [counted, setCounted] = useState('')
  const [reason, setReason] = useState('')
  const post = useMutation({
    mutationFn: (body: { expectedRevision: string; counted: string; reason?: string }) => request<Count>(token,
      endpoint(business.id, `${reservePath(scope)}/counts`), { method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }) }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['cash-reserve', business.id, branch.id] })
      onSaved()
    },
  })
  const validCount = countPattern.test(counted)
  const [whole = '', fraction = ''] = counted.split('.')
  const differs = current.expected !== null && validCount &&
    BigInt(whole + fraction.padEnd(2, '0')) !== BigInt(current.expected.replace('.', ''))
  const stale = post.error instanceof ApiError && post.error.code === 'RESERVE_CHANGED'
  const canSubmit = validCount && (!differs || Boolean(reason.trim())) && !stale && !post.isPending

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    post.mutate({ expectedRevision: current.revision, counted, ...(reason.trim() && { reason: reason.trim() }) })
  }

  return <Modal title={current.openingCountId ? 'Record reserve count' : 'Record opening cash'}
    description={`Enter the physical reserve count for ${branch.name}.`} onClose={close} closeDisabled={post.isPending}>
    <form onSubmit={submit}>
      <fieldset className="panel-notice phase3-form" disabled={post.isPending || stale}>
        {current.expected !== null && <p>Expected reserve cash <strong>{money(current.expected, business.currency)}</strong></p>}
        <Field label={`Counted reserve cash (${business.currency})`}><input required inputMode="decimal" pattern={decimalCost} maxLength={15}
          value={counted} onChange={(event) => setCounted(event.target.value)} /></Field>
        <Field label={differs ? 'Reason for difference' : 'Note (optional)'}><textarea maxLength={250} required={differs}
          value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      </fieldset>
      {post.isError && <div className="panel-notice"><ErrorNotice error={post.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={close} disabled={post.isPending}>Cancel</button>
        {stale ? <button type="button" className="button button-primary" onClick={refresh}>Refresh reserve</button> :
          <button type="submit" className="button button-primary" disabled={!canSubmit}>{post.isPending ? 'Saving…' : 'Save count'}</button>}
      </div>
    </form>
  </Modal>
}

function MovementsDialog({ token, scope, opening, close }: Context & { opening: string; close: () => void }) {
  const { business, branch } = scope
  const [page, setPage] = useState(1)
  const result = useQuery({
    queryKey: ['cash-reserve', business.id, branch.id, 'movements', opening, page],
    queryFn: ({ signal }) => request<Page<Movement>>(token,
      endpoint(business.id, `${reservePath(scope)}/counts/${opening}/movements`, { page }), { signal }),
  })
  return <Modal title="Reserve drawer movements" description={branch.name} className="receipt-dialog" onClose={close}>
    <TablePage data={result.data} loading={result.isPending} error={result.error} retry={() => void result.refetch()}
      page={page} setPage={setPage} headers={['Recorded', 'Drawer', 'Movement', 'Amount', 'Reason']}
      render={result.data?.items.map((row) => <tr key={row.id}>
        <td>{businessDate(row.createdAt, business.timeZone)}</td><td>{row.drawer}</td>
        <td>{row.direction === 'out' ? 'Received from drawer' : 'Issued to drawer'}{row.reversesId && <small className="block">Reversal</small>}</td>
        <td className="numeric">{money(row.amount, business.currency)}</td><td>{row.reason}</td>
      </tr>)} />
  </Modal>
}
