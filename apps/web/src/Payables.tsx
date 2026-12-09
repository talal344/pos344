import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, ReceiptText } from 'lucide-react'
import { businessDate, calendarDay, endpoint, money, paymentLabels, request, type Business, type Page } from './api'
import { decimalCost, SearchBox, TablePage, useCommandId } from './InventoryCommon'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Props = { token: string; business: Business }
type Invoice = { id: string; supplier: string; reference: string; amount: string; balance: string; dueOn: string; reversed: boolean }
type OpenReceipt = { id: string; number: string; supplier: string; supplierId: string; amount: string }
type Activity = { id: string; kind: 'payment' | 'reversal'; targetId: string; amount: string; method: 'cash' | 'bank_transfer' | null
  reference: string | null; note: string; createdAt: string; reversed: boolean }
type Detail = Invoice & { note: string; receipts: Array<{ id: string; number: string }>; activity: Activity[] }
type Mode = { kind: 'payment' } | { kind: 'reversal'; id: string; label: string }

const dateStyle: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }

function usePostPayable({ token, business }: Props) {
  const client = useQueryClient()
  const commandId = useCommandId()
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState<unknown>()
  async function post(path: string, body: object, saved: (id: string) => void) {
    if (posting) return
    setError(undefined)
    setPosting(true)
    try {
      const result = await request<{ id: string }>(token, endpoint(business.id, path), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId({ path, ...body }) }),
      })
      await Promise.all(['payables', 'receivables', 'accounting'].map((key) => client.invalidateQueries({ queryKey: [key, business.id] })))
      saved(result.id)
    } catch (caught) {
      setError(caught)
    } finally {
      setPosting(false)
    }
  }
  return { post, posting, error, clearError: () => setError(undefined) }
}

export default function Payables({ token, business }: Props) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [creating, setCreating] = useState(false)
  const [invoice, setInvoice] = useState<string>()
  const result = useQuery({
    queryKey: ['payables', business.id, 'invoices', query.trim(), page],
    queryFn: ({ signal }) => request<Page<Invoice>>(token, endpoint(business.id, 'payables/invoices', { q: query.trim(), page }), { signal }),
  })
  const editable = business.permissions.includes('accounting.write')
  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounting <span>/</span> Payables</p><h1>Supplier invoices</h1></div>
      {editable && <button className="button button-primary" type="button" onClick={() => setCreating(true)}><Plus size={16} /> Record supplier invoice</button>}
    </div>
    <article className="card">
      <div className="table-toolbar"><SearchBox label="Find supplier invoices" value={query} onChange={(value) => { setQuery(value); setPage(1) }} /></div>
      <TablePage data={result.data} loading={result.isPending} error={result.error} retry={() => void result.refetch()}
        page={page} setPage={setPage} headers={['Supplier invoice', 'Supplier', 'Due date', 'Amount', 'Balance', 'Status']}
        render={result.data?.items.map((item) => <tr key={item.id}>
          <td><button type="button" className="text-button" onClick={() => setInvoice(item.id)}>{item.reference}</button></td>
          <td>{item.supplier}</td><td>{calendarDay(item.dueOn, dateStyle)}</td><td>{money(item.amount, business.currency)}</td>
          <td>{money(item.balance, business.currency)}</td>
          <td><Status value={item.reversed ? 'Reversed' : item.balance === '0.00' ? 'Paid' : 'Open'} /></td>
        </tr>)} />
    </article>
    {creating && editable && <NewSupplierInvoice token={token} business={business} close={() => setCreating(false)}
      saved={(id) => { setCreating(false); setInvoice(id) }} />}
    {invoice && <SupplierInvoice token={token} business={business} invoiceId={invoice} close={() => setInvoice(undefined)} />}
  </section>
}

function NewSupplierInvoice({ token, business, close, saved }: Props & { close: () => void; saved: (id: string) => void }) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<OpenReceipt[]>([])
  const [reference, setReference] = useState('')
  const [dueOn, setDueOn] = useState('')
  const receipts = useQuery({
    queryKey: ['payables', business.id, 'receipts', query.trim(), page],
    queryFn: ({ signal }) => request<OpenReceipt[]>(token, endpoint(business.id, 'payables/receipts', { q: query.trim(), page, limit: 12 }), { signal }),
  })
  const { post, posting, error } = usePostPayable({ token, business })
  const supplier = selected[0]?.supplierId
  const total = selected.reduce((sum, receipt) => sum + BigInt(receipt.amount.replace('.', '')), 0n)
  const totalAmount = `${total / 100n}.${String(total % 100n).padStart(2, '0')}`

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!selected.length) return
    void post('payables/invoices', { receiptIds: selected.map(({ id }) => id), reference, dueOn }, saved)
  }

  return <Modal title="Record supplier invoice" description="Match the invoice to posted goods receipts from its supplier."
    className="phase3-dialog" onClose={() => { if (!posting) close() }}>
    <form onSubmit={submit}>
      <fieldset className="panel-notice phase3-form" disabled={posting}>
        {error ? <ErrorNotice error={error} /> : null}
        <SearchBox label="Find unbilled receipts" value={query} onChange={(value) => { setQuery(value); setPage(1) }} />
        {receipts.isPending && <Skeleton className="table-skeleton" />}
        {receipts.isError && <ErrorNotice error={receipts.error} retry={() => void receipts.refetch()} />}
        {receipts.data?.length === 0 && <Empty title="No unbilled goods receipts found" />}
        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
          {receipts.data?.map((item) => {
            const chosen = selected.some(({ id }) => id === item.id)
            return <li key={item.id}><label className="flex items-center gap-3 py-2">
              <input type="checkbox" checked={chosen} disabled={!chosen && ((supplier && supplier !== item.supplierId) || selected.length >= 50)}
                onChange={() => setSelected(chosen ? selected.filter(({ id }) => id !== item.id) : [...selected, item])} />
              <span>{item.number} · {item.supplier} · {money(item.amount, business.currency)}</span>
            </label></li>
          })}
        </ul>
        {(page > 1 || receipts.data?.length === 12) && <div className="flex gap-2">
          <button className="button button-sm" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous receipts</button>
          <button className="button button-sm" type="button" disabled={receipts.data?.length !== 12} onClick={() => setPage(page + 1)}>Next receipts</button>
        </div>}
        {!!selected.length && <div><strong>{selected[0]?.supplier} · {money(totalAmount, business.currency)}</strong>
          <ul>{selected.map((item) => <li key={item.id} className="flex items-center justify-between gap-2">
            {item.number}<button className="text-button" type="button" onClick={() => setSelected(selected.filter(({ id }) => id !== item.id))}>Remove {item.number}</button>
          </li>)}</ul>
        </div>}
        <Field label="Supplier invoice number"><input required maxLength={80} value={reference} onChange={(event) => setReference(event.target.value)} /></Field>
        <Field label="Payment due date"><input type="date" required value={dueOn} onChange={(event) => setDueOn(event.target.value)} /></Field>
      </fieldset>
      <div className="modal-actions">
        <button className="button" type="button" disabled={posting} onClick={close}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={posting || !selected.length || !reference.trim() || !dueOn}>
          {posting ? 'Posting…' : 'Post supplier invoice'}
        </button>
      </div>
    </form>
  </Modal>
}

function SupplierInvoice({ token, business, invoiceId, close }: Props & { invoiceId: string; close: () => void }) {
  const [mode, setMode] = useState<Mode>()
  const detail = useQuery({
    queryKey: ['payables', business.id, 'invoice', invoiceId],
    queryFn: ({ signal }) => request<Detail>(token, endpoint(business.id, `payables/invoices/${invoiceId}`), { signal }),
  })
  const invoice = detail.data
  const editable = business.permissions.includes('accounting.write')
  const activePayments = invoice?.activity.some((entry) => entry.kind === 'payment' && !entry.reversed)
  if (mode && invoice && editable) return <AccountingPaymentForm key={mode.kind} token={token} business={business}
    paying={mode.kind === 'payment'} title={mode.kind === 'payment' ? 'Record supplier payment' : `Reverse ${mode.label}`}
    path={mode.kind === 'payment' ? `payables/invoices/${invoice.id}/payments` : `payables/documents/${mode.id}/reverse`}
    balance={invoice.balance} submitLabel={mode.kind === 'payment' ? 'Post supplier payment' : 'Post reversal'}
    close={() => setMode(undefined)} />
  const format = (value: string) => money(value, business.currency)

  return <Modal title="Supplier invoice" description={invoice ? `${invoice.reference} · ${invoice.supplier}` : 'Retrieve the recorded invoice.'}
    className="phase3-dialog" onClose={close}>
    <div className="panel-notice space-y-3">
      {detail.isPending && <Skeleton className="table-skeleton" />}
      {detail.isError && <ErrorNotice error={detail.error} retry={() => void detail.refetch()} />}
      {invoice && !detail.isError && <>
        <div className="flex flex-wrap justify-between gap-3"><span>Invoiced <strong>{format(invoice.amount)}</strong></span>
          <span>Balance <strong>{format(invoice.balance)}</strong></span>
          <Status value={invoice.reversed ? 'Reversed' : invoice.balance === '0.00' ? 'Paid' : 'Open'} />
        </div>
        <p>Due {calendarDay(invoice.dueOn, dateStyle)}</p>
        <p>Goods receipts {invoice.receipts.map(({ number }) => number).join(', ')}</p>
        {invoice.note && <p>{invoice.note}</p>}
        {!!invoice.activity.length && <section><h3 className="font-semibold">Invoice activity</h3>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">{invoice.activity.map((entry) => <li key={entry.id} className="py-2">
            <div className="flex items-center justify-between gap-3">
              <strong>{entry.method ? `${paymentLabels[entry.method]} payment` : 'Reversal'} · {format(entry.amount)}</strong>
              {entry.reversed && <Status value="Reversed" />}
              {editable && entry.kind === 'payment' && !entry.reversed && <button type="button" className="text-button"
                onClick={() => setMode({ kind: 'reversal', id: entry.id, label: 'payment' })}>Reverse payment</button>}
            </div>
            <p className="text-sm">{businessDate(entry.createdAt, business.timeZone)}{entry.reference && ` · ${entry.reference}`}</p>
            {entry.note && <p className="text-sm">{entry.note}</p>}
          </li>)}</ul>
        </section>}
      </>}
    </div>
    <div className="modal-actions">
      <button className="button" type="button" onClick={close}>Close</button>
      {!!invoice && editable && !detail.isError && !invoice.reversed && !activePayments && <button className="button" type="button"
        onClick={() => setMode({ kind: 'reversal', id: invoice.id, label: 'invoice' })}>Reverse invoice</button>}
      {!!invoice && editable && !detail.isError && invoice.balance !== '0.00' && <button className="button button-primary" type="button"
        onClick={() => setMode({ kind: 'payment' })}>Record supplier payment</button>}
    </div>
  </Modal>
}

export function AccountingPaymentForm({ token, business, paying, title, path, balance, submitLabel, close }: Props & {
  paying: boolean; title: string; path: string; balance: string; submitLabel: string; close: () => void
}) {
  const [amount, setAmount] = useState(balance)
  const [method, setMethod] = useState<'cash' | 'bank_transfer'>('cash')
  const [reference, setReference] = useState('')
  const [note, setNote] = useState('')
  const { post, posting, error } = usePostPayable({ token, business })
  return <Modal title={title} description={paying ? `Balance ${money(balance, business.currency)}`
    : 'Post a reversal for this document. Confirm any movement of funds before posting.'} onClose={() => { if (!posting) close() }}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (paying) {
        void post(path, { amount, method, ...(method === 'bank_transfer' ? { reference } : {}), note }, close)
      } else {
        void post(path, { note }, close)
      }
    }}>
      <fieldset className="panel-notice phase3-form" disabled={posting}>
        {error ? <ErrorNotice error={error} /> : null}
        {paying && <>
          <Field label="Payment amount"><input required inputMode="decimal" pattern={decimalCost} value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
          <Field label="Payment method"><select value={method} onChange={(event) => setMethod(event.target.value === 'cash' ? 'cash' : 'bank_transfer')}>
            <option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option>
          </select></Field>
          {method === 'bank_transfer' && <Field label="Transaction reference"><input required maxLength={80} value={reference}
            onChange={(event) => setReference(event.target.value)} /></Field>}
        </>}
        <Field label={paying ? 'Note' : 'Reversal reason'}><textarea required={!paying} maxLength={500} value={note}
          onChange={(event) => setNote(event.target.value)} /></Field>
      </fieldset>
      <div className="modal-actions"><button className="button" type="button" disabled={posting} onClick={close}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={posting}>{posting ? 'Posting…' : submitLabel}</button>
      </div>
    </form>
  </Modal>
}
