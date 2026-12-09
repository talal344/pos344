import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { businessDate, endpoint, money, paymentLabels, request, type Business, type Page } from './api'
import { SearchBox, TablePage } from './InventoryCommon'
import { AccountingPaymentForm } from './Payables'
import { ErrorNotice, Modal, Skeleton, Status } from './ui'

type Props = { token: string; business: Business }
type Invoice = { id: string; number: string; customer: string; amount: string; balance: string; createdAt: string }
type Activity = { id: string; amount: string; method: 'cash' | 'bank_transfer'; reference: string | null; note: string
  reverses: string | null; reversed: boolean; createdAt: string }
type Detail = Invoice & { credits: string; activity: Activity[] }

export default function Receivables({ token, business }: Props) {
  const [filter, setFilter] = useState('')
  const [page, setPage] = useState(1)
  const [invoice, setInvoice] = useState<string>()
  const data = useQuery({
    queryKey: ['receivables', business.id, 'sales', filter.trim(), page],
    queryFn: ({ signal }) => request<Page<Invoice>>(token, endpoint(business.id, 'receivables/sales', { q: filter.trim(), page }), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ReceiptText size={14} /> Accounting <span>/</span> Receivables</p>
      <h1>Customer receivables</h1></div></div>
    <article className="card">
      <div className="table-toolbar"><SearchBox label="Find customer receivables" value={filter} onChange={(value) => { setFilter(value); setPage(1) }} /></div>
      <TablePage data={data.data} loading={data.isPending} error={data.error} retry={() => void data.refetch()}
        page={page} setPage={setPage} headers={['Invoice', 'Customer', 'Charged', 'Outstanding', 'Sale date']}
        render={data.data?.items.map((item) => <tr key={item.id}>
          <td><button className="text-button" type="button" onClick={() => setInvoice(item.id)}>{item.number}</button></td>
          <td>{item.customer}</td><td>{money(item.amount, business.currency)}</td><td>{money(item.balance, business.currency)}</td>
          <td>{businessDate(item.createdAt, business.timeZone)}</td>
        </tr>)} />
    </article>
    {invoice && <CustomerReceivable token={token} business={business} id={invoice} close={() => setInvoice(undefined)} />}
  </section>
}

function CustomerReceivable({ token, business, id, close }: Props & { id: string; close: () => void }) {
  const [action, setAction] = useState<{ paymentId?: string }>()
  const query = useQuery({
    queryKey: ['receivables', business.id, 'sale', id],
    queryFn: ({ signal }) => request<Detail>(token, endpoint(business.id, `receivables/sales/${id}`), { signal }),
  })
  const invoice = query.data
  const editable = business.permissions.includes('accounting.write')
  if (invoice && action && editable) {
    const reversing = !!action.paymentId
    return <AccountingPaymentForm token={token} business={business} paying={!reversing}
      title={reversing ? 'Reverse customer payment' : 'Record customer payment'}
      path={reversing ? `receivables/payments/${action.paymentId}/reverse` : `receivables/sales/${id}/payments`}
      balance={invoice.balance} submitLabel={reversing ? 'Post reversal' : 'Post customer payment'} close={() => setAction(undefined)} />
  }
  const format = (value: string) => money(value, business.currency)
  return <Modal title="Customer receivable" description={invoice ? `${invoice.number} · ${invoice.customer}` : 'Retrieve the customer’s balance.'}
    className="phase3-dialog" onClose={close}>
    <div className="panel-notice space-y-3">
      {query.isPending && <Skeleton className="table-skeleton" />}
      {query.isError && <ErrorNotice error={query.error} retry={() => void query.refetch()} />}
      {invoice && !query.isError && <>
        <div className="flex flex-wrap justify-between gap-2"><span>Charged <strong>{format(invoice.amount)}</strong></span>
          <span>Outstanding <strong>{format(invoice.balance)}</strong></span></div>
        {invoice.credits !== '0.00' && <p>Sale return credits {format(invoice.credits)}</p>}
        {!!invoice.activity.length && <section><h3 className="font-semibold">Payment activity</h3>
          <ul className="divide-y divide-slate-200 dark:divide-slate-800">{invoice.activity.map((entry) => <li key={entry.id} className="py-2">
            <div className="flex items-center justify-between gap-2">
              <strong>{entry.reverses ? 'Payment reversal' : paymentLabels[entry.method]} · {format(entry.amount)}</strong>
              {entry.reversed && <Status value="Reversed" />}
              {editable && !entry.reverses && !entry.reversed && <button type="button" className="text-button"
                onClick={() => setAction({ paymentId: entry.id })}>Reverse payment</button>}
            </div>
            <p className="text-sm">{businessDate(entry.createdAt, business.timeZone)}{entry.reference && ` · ${entry.reference}`}</p>
            {entry.note && <p className="text-sm">{entry.note}</p>}
          </li>)}</ul>
        </section>}
      </>}
    </div>
    <div className="modal-actions">
      <button className="button" type="button" onClick={close}>Close</button>
      {editable && invoice && !query.isError && invoice.balance !== '0.00' && <button className="button button-primary" type="button"
        onClick={() => setAction({})}>Record customer payment</button>}
    </div>
  </Modal>
}
