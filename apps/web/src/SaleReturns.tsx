import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Printer, RotateCcw } from 'lucide-react'
import { businessDate, endpoint, money, paymentLabels, quantity, receiptContactLines, request, type Page, type PaymentMethod, type SaleDetail, type WorkspaceScope } from './api'
import { decimalQuantity, quantityInMillis, TablePage, useCommandId, useRefreshInventory } from './InventoryCommon'
import { ErrorNotice, Field, Modal, PrintButton, Skeleton } from './ui'

type ReturnSummary = { id: string; saleId: string; saleNumber: string; warehouseName: string; reason: string
  currency: string; total: string; tax: string; createdAt: string }
type Refund = { id: string; method: PaymentMethod; amount: string; reference: string | null }
type ReturnDetail = ReturnSummary & {
  items: Array<{ productId: string; productName: string; sku: string; quantity: string }>
  refunds: Refund[]
}
type ReturnPreview = { warehouseName: string; blocked: string | null; returnId: string | null; payments: Refund[] }
type Props = { token: string; scope: WorkspaceScope }
type ReturnFormProps = Props & { sale: SaleDetail; close: () => void; saved: (id: string) => void }
type ReturnableItem = { productId: string; name: string; quantity: string
  tags: Array<{ id: string; code: string; kind: 'batch' | 'serial'; quantity: string }> }
type ReturnQuote = { version: number; total: string; tax: string; refunds: Refund[] }
const hasRefundReference = (method: PaymentMethod) => method === 'card' || method === 'bank_transfer'

function useReturnPosted(businessId: string, saved: (id: string) => void) {
  const client = useQueryClient()
  const refreshInventory = useRefreshInventory(businessId)
  return async (record: ReturnDetail) => {
    client.setQueryData(['sale-return', businessId, record.id], record)
    await Promise.all([refreshInventory(), ...['sales', 'sale', 'sale-returns', 'sale-return-preview', 'cash-registers', 'receivables'].map((name) =>
      client.invalidateQueries({ queryKey: [name, businessId] }))])
    saved(record.id)
  }
}

export function SaleReturns({ token, scope }: Props) {
  const { business, branch } = scope
  const [page, setPage] = useState(1)
  const [returnId, setReturnId] = useState<string | null>(null)
  const returns = useQuery({
    queryKey: ['sale-returns', business.id, branch.id, page],
    queryFn: ({ signal }) => request<Page<ReturnSummary>>(token, endpoint(business.id, 'sale-returns', { branchId: branch.id, page }), { signal }),
  })

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><RotateCcw size={14} /> Sales <span>/</span> Transactions</p>
      <h1>Sale returns</h1><p className="page-subtitle">{branch.name}</p></div></div>
    <article className="card">
      <TablePage data={returns.data} loading={returns.isPending} error={returns.error} retry={() => void returns.refetch()}
        page={page} setPage={setPage} headers={['Original sale', 'Warehouse', 'Return reason', 'Refunded', 'Date']}
        render={returns.data?.items.map((record) => <tr key={record.id}>
          <td><button className="text-button" type="button" onClick={() => setReturnId(record.id)}>{record.saleNumber}</button></td>
          <td>{record.warehouseName}</td><td>{record.reason}</td><td>{money(record.total, record.currency)}</td>
          <td>{businessDate(record.createdAt, business.timeZone)}</td>
        </tr>)} />
    </article>
    {returnId && <SaleReturnReceipt token={token} scope={scope} returnId={returnId} close={() => setReturnId(null)} />}
  </section>
}

export function SaleReturnReceipt({ token, scope, returnId, close }: Props & { returnId: string; close: () => void }) {
  const { business } = scope
  const detail = useQuery({
    queryKey: ['sale-return', business.id, returnId],
    queryFn: ({ signal }) => request<ReturnDetail>(token, endpoint(business.id, `sale-returns/${returnId}`), { signal }),
  })
  const receipt = detail.data
  const contactLines = receiptContactLines(business)
  const receiptText = receipt && [business.name,
    ...(business.receiptHeader ? [business.receiptHeader] : []), ...contactLines,
    `Return of ${receipt.saleNumber}`, receipt.warehouseName,
    businessDate(receipt.createdAt, business.timeZone), receipt.reason, '',
    ...receipt.items.flatMap((item) => [item.productName, `${item.sku} · ${quantity(item.quantity)}`]), '',
    ...receipt.refunds.map(({ method, amount, reference }) =>
      `${method === 'on_account' ? 'Account credit' : `${paymentLabels[method]} refund`}: ${money(amount, receipt.currency)}${reference ? ` · Ref ${reference}` : ''}`),
    ...(receipt.tax === '0.00' ? [] : [`Tax included: ${money(receipt.tax, receipt.currency)}`]),
    `Total refunded: ${money(receipt.total, receipt.currency)}`,
    ...(business.receiptFooter ? ['', business.receiptFooter] : []),
  ].join('\n')
  return <Modal title="Sale return receipt" description={receipt ? `Return of ${receipt.saleNumber}` : 'Loading return'} onClose={close} className="receipt-dialog">
    <div className="receipt-body">
      {detail.isPending && <Skeleton className="table-skeleton" />}
      {detail.isError && <div className="panel-notice"><ErrorNotice error={detail.error} retry={() => void detail.refetch()} /></div>}
      {receipt && <>
        <div className="panel-notice">
          <strong>{business.name} · {receipt.warehouseName}</strong>
          {business.receiptHeader && <span>{business.receiptHeader}</span>}
          {contactLines.map((line) => <span key={line}>{line}</span>)}
          <span>{businessDate(receipt.createdAt, business.timeZone)}</span>
          <p>{receipt.reason}</p>
        </div>
        <table className="data-table"><thead><tr><th>Returned product</th><th className="numeric">Quantity</th></tr></thead>
          <tbody>{receipt.items.map((item) => <tr key={item.productId}>
            <td>{item.productName}<small className="receipt-sku">{item.sku}</small></td><td className="numeric">{quantity(item.quantity)}</td>
          </tr>)}</tbody>
        </table>
        <div className="receipt-totals">
          {receipt.refunds.map((refund) => <div key={refund.id}>
            <span>{refund.method === 'on_account' ? 'Account credit' : `${paymentLabels[refund.method]} refund`}{refund.reference &&
              <small className="receipt-payment-reference">{refund.reference}</small>}</span>
            <span>{money(refund.amount, receipt.currency)}</span>
          </div>)}
          {receipt.tax !== '0.00' && <div><span>Tax included</span><span>{money(receipt.tax, receipt.currency)}</span></div>}
        </div>
        <div className="receipt-total"><span>Total refunded</span><strong>{money(receipt.total, receipt.currency)}</strong></div>
      </>}
    </div>
    <div className="modal-actions"><button type="button" className="button" onClick={close}>Close</button>
      {receipt && <PrintButton receiptText={receiptText} defaultPaper={business.receiptPaperWidth === 80 ? 80 : 58}><Printer size={16} /> Print return receipt</PrintButton>}</div>
  </Modal>
}

export function SaleReturnForm({ token, scope, sale, close, saved }: ReturnFormProps) {
  const { business } = scope
  const commandId = useCommandId()
  const complete = useReturnPosted(business.id, saved)
  const [reason, setReason] = useState('')
  const [references, setReferences] = useState<Record<string, string>>({})
  const [confirmed, setConfirmed] = useState(false)
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const preview = useQuery({
    queryKey: ['sale-return-preview', business.id, sale.id],
    queryFn: ({ signal }) => request<ReturnPreview>(token, endpoint(business.id, `sale-returns/preview/${sale.id}`), { signal }),
  })
  const details = preview.data
  const eligible = details && !details.blocked && !details.returnId
  const currency = sale.currency ?? business.currency
  const credit = details?.payments.some((payment) => payment.method === 'on_account')

  async function post(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!eligible || !details || !confirmed || !reason.trim() || posting) return
    const refunds = details.payments.filter(({ method }) => hasRefundReference(method)).map(({ id }) => ({
      paymentId: id, reference: references[id]?.trim() ?? '',
    }))
    const body = { reason: reason.trim(), refunds }
    setPosting(true)
    setError(null)
    try {
      const record = await request<ReturnDetail>(token, endpoint(business.id, `sale-returns/sales/${sale.id}`), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      })
      await complete(record)
    } catch (caught) {
      setError(caught)
    } finally {
      setPosting(false)
    }
  }

  return <Modal title="Record full return" description={sale.number} className="phase3-dialog" onClose={() => { if (!posting) close() }}>
    <form onSubmit={(event) => void post(event)}>
      <div className="panel-notice">
        {preview.isPending && <Skeleton className="table-skeleton" />}
        {preview.isError && <ErrorNotice error={preview.error} retry={() => void preview.refetch()} />}
        {error ? <ErrorNotice error={error} /> : null}
        {details?.returnId && <p>This sale already has a full return.</p>}
        {details?.blocked && !details.returnId && <p>{details.blocked}</p>}
        {eligible && <fieldset className="phase3-form" disabled={posting}>
          <p>All items will return to <strong>{details.warehouseName}</strong>. {credit
            ? 'Apply the return to the customer’s unpaid balance.'
            : 'Confirm the amounts already refunded and record a reference for each external payment.'}</p>
          <strong>{credit ? 'Account credit' : 'Total refund'} {money(sale.total, currency)}</strong>
          {details.payments.map((payment, index) => <div className="phase3-line" key={payment.id}>
            <strong>{paymentLabels[payment.method]} · {money(payment.amount, currency)}</strong>
            {payment.reference && <small>Original reference {payment.reference}</small>}
            {hasRefundReference(payment.method) && <Field label={`Refund reference for payment ${index + 1}`}>
              <input required maxLength={64} autoComplete="off" value={references[payment.id] ?? ''}
                onChange={(event) => setReferences((values) => ({ ...values, [payment.id]: event.target.value }))} />
            </Field>}
          </div>)}
          <Field label="Return reason"><textarea required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
          <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>{credit ? 'All items were returned. Apply the listed account credit.' : 'All items were returned and the amounts listed above were refunded.'}</span></label>
        </fieldset>}
      </div>
      <div className="modal-actions">
        <button type="button" className="button" disabled={posting} onClick={close}>Cancel</button>
        {details?.returnId && <button type="button" className="button" disabled={posting}
          onClick={() => { if (details.returnId) saved(details.returnId) }}>View return</button>}
        {eligible && <button type="submit" className="button button-primary" disabled={posting || !confirmed || !reason.trim()}>
          {posting ? 'Posting return…' : 'Post full return'}</button>}
      </div>
    </form>
  </Modal>
}

export function PartialReturnForm({ token, scope, sale, close, saved }: ReturnFormProps) {
  const { business } = scope
  const currency = sale.currency ?? business.currency
  const base = `sale-returns/sales/${sale.id}`
  const [amounts, setAmounts] = useState<Record<string, string>>({})
  const [tagAmounts, setTagAmounts] = useState<Record<string, string>>({})
  const [quote, setQuote] = useState<ReturnQuote>()
  const [reason, setReason] = useState('')
  const [references, setReferences] = useState<Record<string, string>>({})
  const [confirmed, setConfirmed] = useState(false)
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState<unknown>()
  const commandId = useCommandId()
  const complete = useReturnPosted(business.id, saved)
  const remaining = useQuery({
    queryKey: ['sale-return-preview', business.id, sale.id, 'remaining'],
    queryFn: ({ signal }) => request<ReturnableItem[]>(token, endpoint(business.id, `${base}/remaining`), { signal }),
  })
  const items = (remaining.data ?? []).flatMap((item) => {
    const count = amounts[item.productId]
    return count && quantityInMillis(count) > 0n ? [{
      productId: item.productId, quantity: count,
      tags: item.tags.flatMap(({ id }) => {
        const selected = tagAmounts[id]
        return selected && quantityInMillis(selected) > 0n ? [{ tagId: id, quantity: selected }] : []
      }),
    }] : []
  })

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!items.length || posting || (quote && (!confirmed || !reason.trim()))) return
    setPosting(true)
    setError(undefined)
    try {
      if (!quote) {
        const result = await request<ReturnQuote>(token, endpoint(business.id, `${base}/partial/quote`), {
          method: 'POST', body: JSON.stringify({ items }),
        })
        setQuote(result)
        setConfirmed(false)
      } else {
        const refunds = quote.refunds.filter((payment) => hasRefundReference(payment.method)).map(({ id }) => ({
          paymentId: id, reference: references[id]?.trim() ?? '',
        }))
        const body = { items, reason, refunds, version: quote.version }
        const record = await request<ReturnDetail>(token, endpoint(business.id, `${base}/partial`), {
          method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
        })
        await complete(record)
      }
    } catch (caught) {
      setError(caught)
    } finally {
      setPosting(false)
    }
  }

  return <Modal title="Record partial return" description={sale.number} className="phase3-dialog" onClose={() => { if (!posting) close() }}>
    <form onSubmit={(event) => void submit(event)}>
      <fieldset className="panel-notice phase3-form" disabled={posting}>
        {remaining.isPending && <Skeleton className="table-skeleton" />}
        {remaining.isError && <ErrorNotice error={remaining.error} retry={() => void remaining.refetch()} />}
        {remaining.data?.length === 0 && <p>All items have been returned.</p>}
        {error ? <ErrorNotice error={error} /> : null}
        {!quote && remaining.data?.map((item) => <div className="phase3-line" key={item.productId}>
          <strong>{item.name} · {quantity(item.quantity)} available to return</strong>
          <Field label={`Return quantity for ${item.name}`}><input inputMode="decimal" pattern={decimalQuantity}
            value={amounts[item.productId] ?? ''} onChange={(event) => setAmounts({ ...amounts, [item.productId]: event.target.value })} /></Field>
          {item.tags.map((tag) => tag.kind === 'serial'
            ? <label className="flex items-center gap-2" key={tag.id}><input type="checkbox" checked={tagAmounts[tag.id] === '1'}
              onChange={(event) => setTagAmounts({ ...tagAmounts, [tag.id]: event.target.checked ? '1' : '' })} /> Serial {tag.code}</label>
            : <Field label={`Return quantity from batch ${tag.code} (${quantity(tag.quantity)} available)`} key={tag.id}>
              <input inputMode="decimal" pattern={decimalQuantity} value={tagAmounts[tag.id] ?? ''}
                onChange={(event) => setTagAmounts({ ...tagAmounts, [tag.id]: event.target.value })} />
            </Field>)}
        </div>)}
        {quote && <>
          <strong>{quote.refunds.some((refund) => refund.method === 'on_account') ? 'Account credit' : 'Total refund'} {money(quote.total, currency)}</strong>
          {quote.tax !== '0.00' && <p>Includes {money(quote.tax, currency)} tax.</p>}
          {quote.refunds.map((refund, index) => <div className="phase3-line" key={refund.id}>
            <strong>{paymentLabels[refund.method]} · {money(refund.amount, currency)}</strong>
            {refund.reference && <small>Original reference {refund.reference}</small>}
            {hasRefundReference(refund.method) && <Field label={`Refund reference for payment ${index + 1}`}>
              <input required maxLength={64} value={references[refund.id] ?? ''}
                onChange={(event) => setReferences({ ...references, [refund.id]: event.target.value })} />
            </Field>}
          </div>)}
          <Field label="Return reason"><textarea required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
          <label className="flex items-start gap-2"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>{quote.refunds.some((refund) => refund.method === 'on_account')
              ? 'The selected items were returned. Apply the listed account credit.'
              : 'The selected items were returned and the listed refunds are complete.'}</span></label>
        </>}
      </fieldset>
      <div className="modal-actions">
        <button className="button" type="button" disabled={posting} onClick={close}>Cancel</button>
        {quote && <button className="button" type="button" disabled={posting} onClick={() => {
          setQuote(undefined); setError(undefined); setReferences({}); void remaining.refetch()
        }}>Edit return quantities</button>}
        <button className="button button-primary" type="submit" disabled={posting || !items.length || (!!quote && !confirmed)}>
          {posting ? 'Saving…' : quote ? 'Post partial return' : 'Review refund'}
        </button>
      </div>
    </form>
  </Modal>
}
