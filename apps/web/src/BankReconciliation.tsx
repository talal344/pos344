import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { ApiError, businessDate, endpoint, localDay, money, request, type Business, type Page } from './api'
import { decimalCost, TablePage, useCommandId } from './InventoryCommon'
import { ErrorNotice, Field, Modal } from './ui'

type Context = { token: string; business: Business }
type Current = { id: string; nextFrom: string; coverageStart: string; ending: string }
type Statement = { id: string; from: string; through: string; opening: string; ending: string; recordedAt: string;
  reopenedAt: string | null; reopenReason: string | null; matchedCount: number }
type Summary = Page<Statement> & { current: Current | null; revision: string }
type Movement = { id: string; day: string; description: string; amount: string }
type Dates = { from: string; through: string }
type CloseCommand = { revision: string; through: string; ending: string; journalIds: string[]; first?: { from: string; opening: string } }

const path = 'accounting/bank-reconciliation'
const balancePattern = `-?${decimalCost}`
const validBalance = new RegExp(`^${balancePattern}$`)
const selectionLimit = 2000

function minor(value: string) {
  const [whole = '0', cents = ''] = value.split('.')
  return BigInt(whole + cents.padEnd(2, '0'))
}

function formatMinor(value: bigint, currency: string) {
  const magnitude = value < 0n ? -value : value
  return money(`${value < 0n ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`, currency)
}

export default function BankReconciliation({ token, business }: Context) {
  const cache = useQueryClient()
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<{ current: Current | null; revision: string }>()
  const [viewing, setViewing] = useState<Statement>()
  const [reopening, setReopening] = useState<Statement>()
  const [notice, setNotice] = useState('')
  const key = ['bank-reconciliation', business.id]
  const history = useQuery({
    queryKey: [...key, 'history', page],
    queryFn: ({ signal }) => request<Summary>(token, endpoint(business.id, path, { page }), { signal }),
  })
  const today = localDay(business.timeZone)
  const canWrite = business.permissions.includes('accounting.write')
  const latest = history.data?.current
  const refresh = () => cache.invalidateQueries({ queryKey: key })

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounts</p>
        <h1>Bank reconciliation</h1><p className="page-subtitle">1020 · Bank Transfers</p></div>
      {canWrite && history.isSuccess && (!latest || latest.nextFrom <= today) && <button type="button"
        className="button button-primary" onClick={() => {
          setNotice('')
          setEditing({ current: history.data.current, revision: history.data.revision })
        }}>Reconcile statement</button>}
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    <article className="card">
      <div className="card-heading"><div><h2>Statement history</h2>
        {latest && <p>Next statement starts {latest.nextFrom} with an opening balance of {money(latest.ending, business.currency)}.</p>}
      </div></div>
      <TablePage data={history.data} loading={history.isPending} error={history.error} retry={() => void history.refetch()}
        page={page} setPage={setPage} headers={['From', 'Through', 'Opening balance', 'Ending balance', 'Status', 'Matches', 'Actions']}
        render={history.data?.items.map((statement) => <tr key={statement.id}>
          <td>{statement.from}</td><td>{statement.through}</td>
          <td className="numeric">{money(statement.opening, business.currency)}</td>
          <td className="numeric">{money(statement.ending, business.currency)}</td>
          <td>{statement.reopenedAt ? 'Reopened' : 'Reconciled'}</td>
          <td>{statement.matchedCount}</td>
          <td><div className="flex flex-wrap gap-3">
            <button type="button" className="text-button" onClick={() => setViewing(statement)}>View statement</button>
            {canWrite && latest?.id === statement.id && <button type="button" className="text-button"
              onClick={() => { setNotice(''); setReopening(statement) }}>Reopen</button>}
          </div></td>
        </tr>)} />
    </article>
    {editing && <CloseDialog token={token} business={business} review={editing}
      close={() => setEditing(undefined)} refresh={refresh} onSaved={() => {
        setPage(1)
        setEditing(undefined)
        setNotice('Bank statement reconciled.')
      }} />}
    {viewing && <StatementDialog token={token} business={business} statement={viewing} close={() => setViewing(undefined)} />}
    {reopening && <ReopenDialog token={token} business={business} statement={reopening}
      close={() => setReopening(undefined)} refresh={refresh} onSaved={() => {
        setReopening(undefined)
        setNotice('Bank statement reopened. Its bank movements are available to match again.')
      }} />}
  </section>
}

function CloseDialog({ token, business, review, close, refresh, onSaved }: Context & {
  review: { current: Current | null; revision: string }; close: () => void; refresh: () => Promise<unknown>; onSaved: () => void
}) {
  const { current, revision } = review
  const today = localDay(business.timeZone)
  const [from, setFrom] = useState(current?.nextFrom ?? `${today.slice(0, 7)}-01`)
  const [through, setThrough] = useState(today)
  const [opening, setOpening] = useState(current?.ending ?? '')
  const [ending, setEnding] = useState('')
  const [dates, setDates] = useState<Dates>()
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Record<string, string>>({})
  const commandId = useCommandId()
  const coverageStart = current?.coverageStart ?? from
  const movements = useQuery({
    queryKey: ['bank-reconciliation', business.id, 'movements', revision, dates, page],
    queryFn: ({ signal }) => request<Page<Movement>>(token, endpoint(business.id, `${path}/movements`, { ...dates, page }), { signal }),
    enabled: Boolean(dates),
  })
  const save = useMutation({
    mutationFn: (body: CloseCommand) => request<{ id: string }>(token, endpoint(business.id, path), {
      method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
    }),
    onSuccess: async () => { await refresh(); onSaved() },
  })

  const reviewed = dates?.from === coverageStart && dates.through === through
  const count = Object.keys(selected).length
  const net = Object.values(selected).reduce((total, value) => total + minor(value), 0n)
  const expected = validBalance.test(opening) ? minor(opening) + net : null
  const difference = expected !== null && validBalance.test(ending) ? minor(ending) - expected : null
  const stale = save.error instanceof ApiError && save.error.code === 'STATEMENT_CHANGED'
  const unavailable = save.error instanceof ApiError && save.error.code === 'BANK_MOVEMENT_UNAVAILABLE'
  const ready = reviewed && movements.isSuccess && difference === 0n && !save.isPending && !stale && !unavailable

  function load(event: FormEvent) {
    event.preventDefault()
    if (reviewed && page === 1) void movements.refetch()
    setDates({ from: coverageStart, through })
    setSelected({})
    setPage(1)
    save.reset()
  }

  function toggle(movement: Movement) {
    setSelected((previous) => {
      const next = { ...previous }
      if (movement.id in next) delete next[movement.id]
      else if (Object.keys(previous).length < selectionLimit) next[movement.id] = movement.amount
      return next
    })
  }

  return <Modal title="Reconcile bank statement" description="Use your statement to select the posted bank movements that cleared."
    onClose={close} closeDisabled={save.isPending}>
    <div className="panel-notice">
      <form className="flex flex-wrap items-end gap-3" onSubmit={load}>
        <Field label="Statement start"><input type="date" required disabled={Boolean(current) || save.isPending || stale}
          max={through} value={from} onChange={(event) => setFrom(event.target.value)} /></Field>
        <Field label="Statement end"><input type="date" required disabled={save.isPending || stale} min={from}
          max={today} value={through} onChange={(event) => setThrough(event.target.value)} /></Field>
        <button type="submit" disabled={save.isPending || stale} className="button">Load bank movements</button>
      </form>
    </div>
    <fieldset className="panel-notice flex flex-wrap gap-3" disabled={save.isPending || stale}>
      <Field label={`Opening balance (${business.currency})`}><input required inputMode="decimal" pattern={balancePattern}
        maxLength={16} readOnly={Boolean(current)} value={opening} onChange={(event) => setOpening(event.target.value)} /></Field>
      <Field label={`Ending balance (${business.currency})`}><input required inputMode="decimal" pattern={balancePattern}
        maxLength={16} value={ending} onChange={(event) => setEnding(event.target.value)} /></Field>
    </fieldset>
    {reviewed && <TablePage data={movements.data} loading={movements.isPending} error={movements.error}
      retry={() => void movements.refetch()} page={page} setPage={setPage}
      headers={['Match', 'Posted date', 'Description', 'Bank movement']}
      render={movements.data?.items.map((movement) => <tr key={movement.id}>
        <td><input type="checkbox" aria-label={`Match ${movement.description} on ${movement.day}`}
          disabled={save.isPending || stale || (count >= selectionLimit && !(movement.id in selected))}
          checked={movement.id in selected} onChange={() => toggle(movement)} /></td>
        <td>{movement.day}</td><td>{movement.description}</td><td className="numeric">{money(movement.amount, business.currency)}</td>
      </tr>)} />}
    <div className="panel-notice">
      {count >= selectionLimit && <p>Up to {selectionLimit.toLocaleString()} movements can be matched per statement.</p>}
      <dl className="flex flex-wrap gap-6" aria-label="Reconciliation totals">
        <div><dt>Selected movements ({count})</dt><dd>{formatMinor(net, business.currency)}</dd></div>
        <div><dt>Calculated ending</dt><dd>{expected === null ? '—' : formatMinor(expected, business.currency)}</dd></div>
        <div><dt>Difference</dt><dd>{difference === null ? '—' : formatMinor(difference, business.currency)}</dd></div>
      </dl>
      {save.isError && <ErrorNotice error={save.error} />}
    </div>
    <div className="modal-actions">
      <button type="button" className="button" onClick={close} disabled={save.isPending}>Cancel</button>
      {stale ? <button type="button" className="button button-primary"
        onClick={() => { void refresh(); close() }}>Refresh reconciliation</button> :
        <button type="button" className="button button-primary" disabled={!ready} onClick={() => save.mutate({
          revision, through, ending, journalIds: Object.keys(selected).sort(), ...(!current && { first: { from, opening } }),
        })}>{save.isPending ? 'Saving…' : 'Save reconciliation'}</button>}
    </div>
  </Modal>
}

function StatementDialog({ token, business, statement, close }: Context & { statement: Statement; close: () => void }) {
  const [page, setPage] = useState(1)
  const matches = useQuery({
    queryKey: ['bank-reconciliation', business.id, statement.id, 'matches', page],
    queryFn: ({ signal }) => request<Page<Movement>>(token, endpoint(business.id, `${path}/${statement.id}/matches`, { page }), { signal }),
  })
  return <Modal title="Bank statement" description={`${statement.from} to ${statement.through}`} onClose={close}>
    <div className="panel-notice">
      <p>Reconciled {businessDate(statement.recordedAt, business.timeZone)}</p>
      {statement.reopenedAt && <p>Reopened {businessDate(statement.reopenedAt, business.timeZone)}. {statement.reopenReason}</p>}
    </div>
    <TablePage data={matches.data} loading={matches.isPending} error={matches.error} retry={() => void matches.refetch()}
      page={page} setPage={setPage} headers={['Posted date', 'Description', 'Matched amount']}
      render={matches.data?.items.map((movement) => <tr key={movement.id}>
        <td>{movement.day}</td><td>{movement.description}</td><td className="numeric">{money(movement.amount, business.currency)}</td>
      </tr>)} />
    <div className="modal-actions"><button type="button" className="button" onClick={close}>Close</button></div>
  </Modal>
}

function ReopenDialog({ token, business, statement, close, refresh, onSaved }: Context & {
  statement: Statement; close: () => void; refresh: () => Promise<unknown>; onSaved: () => void
}) {
  const [reason, setReason] = useState('')
  const commandId = useCommandId()
  const reopen = useMutation({
    mutationFn: (body: { reason: string }) => request<{ id: string }>(token, endpoint(business.id, `${path}/${statement.id}/reopen`), {
      method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
    }),
    onSuccess: async () => { await refresh(); onSaved() },
  })
  const stale = reopen.error instanceof ApiError && reopen.error.code === 'STATEMENT_CHANGED'

  return <Modal title="Reopen bank statement" description="The matches become available again and this statement remains in history."
    onClose={close} closeDisabled={reopen.isPending}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (reason.trim() && !reopen.isPending && !stale) reopen.mutate({ reason: reason.trim() })
    }}>
      <fieldset className="panel-notice" disabled={reopen.isPending || stale}>
        <Field label="Reason for reopening"><textarea required maxLength={250} value={reason}
          onChange={(event) => setReason(event.target.value)} /></Field>
      </fieldset>
      {reopen.isError && <div className="panel-notice"><ErrorNotice error={reopen.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" disabled={reopen.isPending} onClick={close}>Cancel</button>
        {stale ? <button type="button" className="button button-primary"
          onClick={() => { void refresh(); close() }}>Refresh reconciliation</button> :
          <button type="submit" className="button button-primary" disabled={!reason.trim() || reopen.isPending}>
            {reopen.isPending ? 'Reopening…' : 'Reopen statement'}
          </button>}
      </div>
    </form>
  </Modal>
}
