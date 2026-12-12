import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Plus, Printer, ReceiptText, Search, Trash2, UserRound } from 'lucide-react'
import {
  businessDate, calendarDay, endpoint, localDay, money, quantity, receiptContactLines, request,
} from './api'
import type { Customer, Page, Product, WorkspaceScope } from './api'
import { decimal, units } from './quick-sale'
import { SaleCheckout, SaleReceiptLookup, type QuotationCart } from './Sales'
import { Empty, ErrorNotice, Field, Modal, PrintButton, Skeleton, Status } from './ui'

// Quotations (sales documents, Retail v1 Tier 2): priced offers to a customer
// with a validity date. Nothing posts until an accepted quotation converts
// through the normal checkout at its quoted prices; promotions do not stack
// on a conversion.

type QuotationStatus = 'draft' | 'sent' | 'accepted' | 'expired' | 'converted' | 'cancelled'

type QuotationSummary = {
  id: string; number: string; branchId: string; warehouseId: string
  customerId: string; customerName: string; status: QuotationStatus; currency: string
  taxRateBps: number; validUntil: string; notes: string | null
  saleId: string | null; saleNumber: string | null
  createdAt: string; updatedAt: string; itemCount: number
  subtotal: string; discount: string; tax: string; total: string
}

type QuotationItem = {
  productId: string; name: string; sku: string; barcode: string | null; categoryId: string | null
  quantity: string; unitPrice: string; total: string; currentPrice: string
  sellableStock: string; stock: string; status: string
}

type QuotationDetail = QuotationSummary & { items: QuotationItem[] }

type DraftLine = { productId: string; name: string; sku: string; quantity: string; unitPrice: string }

const quantityPattern = /^\d{1,9}(\.\d{1,3})?$/
const amountPattern = /^\d{1,12}(\.\d{1,2})?$/
const statusFilters: Array<{ value: string; label: string }> = [
  { value: '', label: 'All statuses' },
  { value: 'draft', label: 'Draft' },
  { value: 'sent', label: 'Sent' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'expired', label: 'Expired' },
  { value: 'converted', label: 'Converted' },
  { value: 'cancelled', label: 'Cancelled' },
]

function lineTotal(line: DraftLine): bigint {
  if (!quantityPattern.test(line.quantity) || !amountPattern.test(line.unitPrice)) return 0n
  return (units(line.quantity, 3) * units(line.unitPrice, 2) + 500n) / 1000n
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function trimQuantity(value: string): string {
  return value.replace(/\.?0+$/, '') || '0'
}

export function Quotations({ token, scope, online, onDirty }: {
  token: string; scope: WorkspaceScope; online: boolean; onDirty: (dirty: boolean) => void
}) {
  const { business, branch, warehouse } = scope
  const client = useQueryClient()
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [editing, setEditing] = useState<QuotationDetail | 'new' | null>(null)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const [converting, setConverting] = useState<QuotationCart | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [notice, setNotice] = useState('')
  const canWrite = business.permissions.includes('sales.write')
  const canDiscount = business.permissions.includes('sales.discount')
  const canCustomers = business.permissions.includes('customers.read')
  const quotations = useQuery({
    queryKey: ['quotations', business.id, branch.id, status, page],
    queryFn: ({ signal }) => request<Page<QuotationSummary>>(token,
      endpoint(business.id, 'quotations', { branchId: branch.id, status, page, limit: 20 }), { signal }),
    enabled: online,
  })
  const maxPages = Math.max(1, Math.ceil((quotations.data?.total ?? 0) / 20))
  useEffect(() => { onDirty(editing !== null || converting !== null) }, [editing, converting, onDirty])

  function refresh() {
    void client.invalidateQueries({ queryKey: ['quotations', business.id] })
  }

  async function openEditor(summary: QuotationSummary) {
    if (busyId) return
    setBusyId(summary.id)
    setError(null)
    try {
      setEditing(await request<QuotationDetail>(token, endpoint(business.id, `quotations/${summary.id}`)))
    } catch (caught) {
      setError(caught)
    } finally {
      setBusyId(null)
    }
  }

  // Conversion re-reads the quotation so stock, status, and prices are fresh,
  // then hands a locked cart to the normal checkout.
  async function convert(summary: QuotationSummary) {
    if (busyId) return
    setBusyId(summary.id)
    setError(null)
    try {
      const detail = await request<QuotationDetail>(token, endpoint(business.id, `quotations/${summary.id}`))
      if (detail.status !== 'accepted') {
        setError(new Error(`Quotation ${detail.number} is ${detail.status}; only an accepted quotation can be converted.`))
        refresh()
        return
      }
      if (detail.warehouseId !== warehouse.id) {
        const name = business.branches.flatMap(({ warehouses }) => warehouses)
          .find(({ id }) => id === detail.warehouseId)?.name
        setError(new Error(`Quotation ${detail.number} is for ${name ?? 'another warehouse'}. Switch warehouse to convert it.`))
        return
      }
      const archived = detail.items.filter((item) => item.status !== 'active')
      if (archived.length) {
        setError(new Error(`Archived items cannot be sold: ${archived.map(({ name }) => name).join(', ')}. Cancel the quotation and quote active products.`))
        return
      }
      const short = detail.items.filter((item) =>
        units(trimQuantity(item.quantity), 3) > units(item.sellableStock, 3))
      if (short.length) {
        setError(new Error(`Not enough stock in ${warehouse.name} for: ${short.map((item) =>
          `${item.name} (quoted ${quantity(item.quantity)}, available ${quantity(item.sellableStock)})`).join(', ')}.`))
        return
      }
      const concession = detail.discount !== '0.00' ||
        detail.items.some((item) => item.unitPrice !== item.currentPrice)
      if (concession && !canDiscount) {
        setError(new Error('This quotation is priced differently from the catalog. Ask a manager with discount permission to convert it.'))
        return
      }
      setViewingId(null)
      setConverting({
        quotationId: detail.id,
        number: detail.number,
        discount: detail.discount,
        customer: {
          id: detail.customerId, name: detail.customerName, phone: null, email: null,
          address: null, taxNumber: null, notes: null, status: 'active', version: 1,
        },
        items: detail.items.map((item) => ({
          quantity: trimQuantity(item.quantity),
          product: {
            id: item.productId, name: item.name, sku: item.sku, barcode: item.barcode,
            categoryId: item.categoryId, price: item.unitPrice,
            stock: item.stock, sellableStock: item.sellableStock,
          },
        })),
      })
    } catch (caught) {
      setError(caught)
    } finally {
      setBusyId(null)
    }
  }

  if (converting) return <>
    <SaleCheckout key={converting.quotationId} token={token} scope={scope} online={online}
      onDirty={onDirty} quotationCart={converting}
      onReceiptClose={() => { setConverting(null); refresh() }} />
    <div className="modal-actions"><button className="button" type="button"
      onClick={() => setConverting(null)}>Back to quotations</button></div>
  </>

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ReceiptText size={14} /> Sales <span>/</span> Transactions</p>
      <h1>Quotations</h1><p className="page-subtitle">Priced offers for {branch.name} · {warehouse.name}. Nothing is charged or deducted until a quotation converts to a sale.</p></div>
      {canWrite && <button className="button button-primary" type="button" disabled={!online || !canCustomers}
        title={canCustomers ? undefined : 'Your role does not allow selecting customers'}
        onClick={() => { setError(null); setNotice(''); setEditing('new') }}>
        <Plus size={16} /> New quotation</button>}
    </div>
    {notice && <div className="notice notice-success" role="status">{notice}</div>}
    {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
    {!online && <p className="panel-notice text-sm">Reconnect to view quotations.</p>}
    <article className="card">
      <div className="table-toolbar">
        <label className="search-control"><span className="sr-only">Filter by status</span>
          <select aria-label="Filter by status" value={status}
            onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
            {statusFilters.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select></label>
      </div>
      {online && quotations.isPending && <Skeleton className="table-skeleton" />}
      {quotations.isError && <div className="panel-notice"><ErrorNotice error={quotations.error} retry={() => void quotations.refetch()} /></div>}
      {quotations.data && quotations.data.items.length === 0 &&
        <Empty title="No quotations" description="Create a quotation to offer priced items to a customer until a validity date." />}
      {!!quotations.data?.items.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Number</th><th>Customer</th><th>Status</th><th>Valid until</th>
          <th className="numeric">Items</th><th className="numeric">Total</th><th className="numeric">Action</th></tr></thead>
        <tbody>{quotations.data.items.map((item) => <tr key={item.id}>
          <td className="table-primary"><button className="text-button" type="button"
            onClick={() => setViewingId(item.id)}>{item.number}</button></td>
          <td>{item.customerName}</td>
          <td><Status value={item.status} /></td>
          <td>{calendarDay(item.validUntil, { dateStyle: 'medium' })}</td>
          <td className="numeric">{item.itemCount}</td>
          <td className="numeric">{money(item.total, item.currency)}</td>
          <td className="numeric">
            <button className="button button-sm" type="button" disabled={busyId !== null}
              onClick={() => setViewingId(item.id)}>View</button>{' '}
            {canWrite && (item.status === 'draft' || item.status === 'sent' || item.status === 'expired') &&
              <><button className="button button-sm" type="button" disabled={busyId !== null}
                onClick={() => void openEditor(item)}>{busyId === item.id ? 'Opening…' : 'Edit'}</button>{' '}</>}
            {canWrite && item.status === 'accepted' &&
              <button className="button button-sm button-primary" type="button" disabled={busyId !== null}
                onClick={() => void convert(item)}>{busyId === item.id ? 'Opening…' : 'Convert to sale'}</button>}
          </td>
        </tr>)}</tbody></table></div>}
      {quotations.data && <div className="table-footer"><span>{quantity(quotations.data.total)} {quotations.data.total === 1 ? 'quotation' : 'quotations'}</span><div>
        <button className="icon-button" type="button" aria-label="Previous quotations page" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button><span>Page {page} of {maxPages}</span><button className="icon-button" type="button" aria-label="Next quotations page" disabled={page >= maxPages} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button></div></div>}
    </article>
    {editing !== null && <QuotationEditor token={token} scope={scope}
      existing={editing === 'new' ? null : editing}
      close={() => setEditing(null)}
      saved={(saved) => {
        setEditing(null)
        setNotice(`Quotation ${saved.number} saved for ${saved.customerName}, valid until ${calendarDay(saved.validUntil, { dateStyle: 'medium' })}.`)
        refresh()
      }} />}
    {viewingId && <QuotationView token={token} scope={scope} quotationId={viewingId}
      close={() => setViewingId(null)}
      edit={(detail) => { setViewingId(null); setEditing(detail) }}
      convert={(detail) => void convert(detail)}
      changed={refresh} />}
  </section>
}

function QuotationEditor({ token, scope, existing, close, saved }: {
  token: string; scope: WorkspaceScope; existing: QuotationDetail | null
  close: () => void; saved: (quotation: QuotationDetail) => void
}) {
  const { business, branch, warehouse } = scope
  const canDiscount = business.permissions.includes('sales.discount')
  const today = localDay(business.timeZone)
  const [customer, setCustomer] = useState<Customer | null>(existing ? {
    id: existing.customerId, name: existing.customerName, phone: null, email: null,
    address: null, taxNumber: null, notes: null, status: 'active', version: 1,
  } : null)
  const [chooseCustomer, setChooseCustomer] = useState(false)
  const [lines, setLines] = useState<DraftLine[]>(() => existing?.items.map((item) => ({
    productId: item.productId, name: item.name, sku: item.sku,
    quantity: trimQuantity(item.quantity), unitPrice: item.unitPrice,
  })) ?? [])
  const [query, setQuery] = useState('')
  const [discountInput, setDiscountInput] = useState(
    existing && existing.discount !== '0.00' ? existing.discount : '')
  const [validUntil, setValidUntil] = useState(existing?.validUntil ?? addDays(today, 14))
  const [notes, setNotes] = useState(existing?.notes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const search = query.trim()
  const products = useQuery({
    queryKey: ['quotation-products', business.id, warehouse.id, search],
    queryFn: ({ signal }) => request<Page<Product>>(token, endpoint(business.id, 'products',
      { q: search, warehouseId: warehouse.id, limit: 12, status: 'active', forCheckout: 'true' }), { signal }),
    enabled: search.length >= 2,
  })

  const subtotal = lines.reduce((sum, line) => sum + lineTotal(line), 0n)
  const discount = canDiscount && amountPattern.test(discountInput) ? units(discountInput, 2) : 0n
  const revenue = subtotal - discount
  const tax = revenue > 0n ? (revenue * BigInt(business.taxRateBps) + 5000n) / 10_000n : 0n
  const valid = customer !== null && lines.length > 0 && lines.length <= 100 &&
    lines.every((line) => quantityPattern.test(line.quantity) && units(line.quantity, 3) > 0n &&
      amountPattern.test(line.unitPrice)) &&
    (discountInput === '' || amountPattern.test(discountInput)) &&
    subtotal > 0n && discount < subtotal && validUntil >= today

  function add(product: Product) {
    setLines((current) => {
      const found = current.find((line) => line.productId === product.id)
      if (!found) return [...current, {
        productId: product.id, name: product.name, sku: product.sku, quantity: '1', unitPrice: product.price,
      }]
      const next = (quantityPattern.test(found.quantity) ? units(found.quantity, 3) : 0n) + 1000n
      return current.map((line) => line.productId === product.id
        ? { ...line, quantity: trimQuantity(`${next / 1000n}.${String(next % 1000n).padStart(3, '0')}`) }
        : line)
    })
  }

  async function save() {
    if (!valid || busy || !customer) return
    setBusy(true)
    setError(null)
    const body = {
      ...(existing ? {} : { branchId: branch.id, warehouseId: warehouse.id }),
      customerId: customer.id,
      validUntil,
      ...(notes.trim() ? { notes: notes.trim() } : existing ? { notes: null } : {}),
      ...(discount > 0n ? { discount: decimal(discount) } : {}),
      items: lines.map((line) => ({
        productId: line.productId, quantity: line.quantity, unitPrice: decimal(units(line.unitPrice, 2)),
      })),
    }
    try {
      saved(await request<QuotationDetail>(token,
        endpoint(business.id, existing ? `quotations/${existing.id}` : 'quotations'),
        { method: existing ? 'PUT' : 'POST', body: JSON.stringify(body) }))
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  return <Modal title={existing ? `Edit quotation ${existing.number}` : 'New quotation'}
    description="Quoted prices are honored until the validity date. Nothing is charged or deducted until conversion."
    onClose={() => { if (!busy) close() }}>
    <form onSubmit={(event) => { event.preventDefault(); void save() }}>
      <div className="panel-notice">
        {error ? <ErrorNotice error={error} /> : null}
        <div className="checkout-customer">
          <div className="heading-with-icon"><UserRound size={16} /><strong>{customer?.name ?? 'No customer selected'}</strong></div>
          <button className="button button-sm" type="button" disabled={busy}
            onClick={() => setChooseCustomer(true)}>{customer ? 'Change customer' : 'Select customer'}</button>
        </div>
        <label className="search-control"><Search size={16} /><input type="search" aria-label="Find quotation products"
          maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder="Search product, SKU, or barcode to add" /></label>
        {products.isError && <ErrorNotice error={products.error} retry={() => void products.refetch()} />}
        {search.length >= 2 && products.data?.items.length === 0 && <Empty title="No active products found" />}
        {!!products.data?.items.length && <div className="search-results">
          {products.data.items.map((product) => <button key={product.id} className="result-button" type="button"
            disabled={busy} onClick={() => add(product)}>
            <span>{product.name}<small>{product.sku} · {quantity(product.sellableStock ?? product.stock ?? '0')} in stock</small></span>
            <span>{money(product.price, business.currency)}</span>
          </button>)}
        </div>}
        {lines.length === 0
          ? <Empty title="No items yet" description="Search above and select products to quote." />
          : <div className="table-scroll"><table className="data-table">
            <thead><tr><th>Product</th><th className="numeric">Quantity</th>
              <th className="numeric">Unit price</th><th className="numeric">Total</th><th /></tr></thead>
            <tbody>{lines.map((line) => <tr key={line.productId}>
              <td className="table-primary">{line.name}<small className="receipt-sku">{line.sku}</small></td>
              <td className="numeric"><input aria-label={`Quantity for ${line.name}`} inputMode="decimal"
                style={{ width: 76 }} value={line.quantity} disabled={busy}
                onChange={(event) => setLines((current) => current.map((row) =>
                  row.productId === line.productId ? { ...row, quantity: event.target.value } : row))} /></td>
              <td className="numeric"><input aria-label={`Unit price for ${line.name}`} inputMode="decimal"
                style={{ width: 96 }} value={line.unitPrice} disabled={busy} readOnly={!canDiscount}
                title={canDiscount ? undefined : 'Catalog price; discount permission is needed to quote a different price'}
                onChange={(event) => setLines((current) => current.map((row) =>
                  row.productId === line.productId ? { ...row, unitPrice: event.target.value } : row))} /></td>
              <td className="numeric">{money(decimal(lineTotal(line)), business.currency)}</td>
              <td className="numeric"><button className="icon-button" type="button" disabled={busy}
                aria-label={`Remove ${line.name}`}
                onClick={() => setLines((current) => current.filter((row) => row.productId !== line.productId))}>
                <Trash2 size={15} /></button></td>
            </tr>)}</tbody></table></div>}
        <div className="form-grid">
          {canDiscount && <Field label={`Discount (${business.currency})`}
            error={discountInput !== '' && !amountPattern.test(discountInput)
              ? 'Enter an amount with up to two decimal places.'
              : discount > 0n && discount >= subtotal ? 'The discount must be smaller than the subtotal.' : undefined}>
            <input value={discountInput} inputMode="decimal" maxLength={14} placeholder="0.00" disabled={busy}
              onChange={(event) => setDiscountInput(event.target.value)} /></Field>}
          <Field label="Valid until"
            error={validUntil < today ? 'The validity date cannot be in the past.' : undefined}>
            <input type="date" value={validUntil} min={today} disabled={busy}
              onChange={(event) => setValidUntil(event.target.value)} /></Field>
          <Field label="Notes (optional)" wide>
            <textarea value={notes} maxLength={2000} rows={2} disabled={busy}
              placeholder="Delivery terms, reference, or anything the customer should see"
              onChange={(event) => setNotes(event.target.value)} /></Field>
        </div>
        <div className="receipt-totals">
          <div><span>Subtotal</span><span>{money(decimal(subtotal), business.currency)}</span></div>
          {discount > 0n && <div><span>Discount</span><span>{money(`-${decimal(discount)}`, business.currency)}</span></div>}
          {business.taxRateBps > 0 && <div><span>Sales tax ({(business.taxRateBps / 100).toFixed(2)}%)</span>
            <span>{money(decimal(tax), business.currency)}</span></div>}
          <div><span>Total</span><strong>{money(decimal(revenue + tax), business.currency)}</strong></div>
        </div>
        {!canDiscount && <p className="page-subtitle">Prices follow the catalog. A manager with discount permission can quote different prices or a discount.</p>}
      </div>
      <div className="modal-actions">
        <button className="button" type="button" disabled={busy} onClick={close}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={busy || !valid}>
          {busy ? 'Saving…' : existing ? 'Save quotation' : 'Create quotation'}</button>
      </div>
    </form>
    {chooseCustomer && <CustomerSearch token={token} businessId={business.id}
      onClose={() => setChooseCustomer(false)}
      onSelect={(selected) => { setCustomer(selected); setChooseCustomer(false) }} />}
  </Modal>
}

function CustomerSearch({ token, businessId, onClose, onSelect }: {
  token: string; businessId: string; onClose: () => void; onSelect: (customer: Customer) => void
}) {
  const [query, setQuery] = useState('')
  const search = query.trim()
  const customers = useQuery({
    queryKey: ['customers', businessId, 'quotation', search],
    queryFn: ({ signal }) => request<Page<Customer>>(token,
      endpoint(businessId, 'customers', { q: search, limit: 10 }), { signal }),
    enabled: search.length >= 2,
  })
  return <Modal title="Select customer" description="Search for the active customer this quotation is for." onClose={onClose}>
    <div className="global-search-content">
      <label className="search-control"><Search size={16} /><input type="search" aria-label="Find quotation customer"
        maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)}
        placeholder="Name, phone, or email" autoFocus /></label>
      {search.length >= 2 && customers.isPending && <Skeleton className="table-skeleton" />}
      {customers.isError && <ErrorNotice error={customers.error} retry={() => void customers.refetch()} />}
      {customers.data?.items.length === 0 && <Empty title="No active customers found" />}
      <div className="search-results">
        {customers.data?.items.map((customer) => <button key={customer.id} className="result-button" type="button"
          onClick={() => onSelect(customer)}>
          <UserRound size={16} /><span>{customer.name}{customer.phone && <small>{customer.phone}</small>}</span>
        </button>)}
      </div>
    </div>
    <div className="modal-actions"><button className="button" type="button" onClick={onClose}>Cancel</button></div>
  </Modal>
}

function QuotationView({ token, scope, quotationId, close, edit, convert, changed }: {
  token: string; scope: WorkspaceScope; quotationId: string; close: () => void
  edit: (detail: QuotationDetail) => void; convert: (detail: QuotationDetail) => void; changed: () => void
}) {
  const { business } = scope
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [viewSale, setViewSale] = useState(false)
  const detail = useQuery({
    queryKey: ['quotation', business.id, quotationId],
    queryFn: ({ signal }) => request<QuotationDetail>(token,
      endpoint(business.id, `quotations/${quotationId}`), { signal }),
  })
  const canWrite = business.permissions.includes('sales.write')
  if (detail.isError || !detail.data) return <Modal title="Quotation" description="Loading quotation details." onClose={close}>
    <div className="panel-notice">{detail.isError
      ? <ErrorNotice error={detail.error} retry={() => void detail.refetch()} />
      : <Skeleton className="table-skeleton" />}</div>
  </Modal>
  const quotation = detail.data
  if (viewSale && quotation.saleId) {
    return <SaleReceiptLookup token={token} scope={scope} saleId={quotation.saleId}
      onClose={() => setViewSale(false)} />
  }
  const contactLines = receiptContactLines(business)
  const branchName = business.branches.find(({ id }) => id === quotation.branchId)?.name
  const warehouseName = business.branches.flatMap(({ warehouses }) => warehouses)
    .find(({ id }) => id === quotation.warehouseId)?.name
  const printText = [business.name, ...contactLines,
    `Quotation ${quotation.number}`, `Customer: ${quotation.customerName}`,
    `Status: ${quotation.status}`,
    `Valid until: ${calendarDay(quotation.validUntil, { dateStyle: 'medium' })}`, '',
    ...quotation.items.flatMap((item) => [item.name,
      `${item.sku} · ${quantity(item.quantity)} × ${money(item.unitPrice, quotation.currency)} · ${money(item.total, quotation.currency)}`]),
    '', `Subtotal: ${money(quotation.subtotal, quotation.currency)}`,
    ...(quotation.discount === '0.00' ? [] : [`Discount: ${money(`-${quotation.discount}`, quotation.currency)}`]),
    ...(quotation.taxRateBps === 0 ? [] : [`Sales tax (${quotation.taxRateBps / 100}%): ${money(quotation.tax, quotation.currency)}`]),
    `Total: ${money(quotation.total, quotation.currency)}`,
    ...(quotation.notes ? ['', quotation.notes] : []),
    '', 'This quotation is not a tax invoice. Prices are honored until the validity date.',
  ].join('\n')

  async function act(action: () => Promise<unknown>) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await action()
      changed()
      await detail.refetch()
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }
  const setStatus = (status: 'sent' | 'accepted' | 'cancelled') => act(() =>
    request(token, endpoint(business.id, `quotations/${quotation.id}/status`),
      { method: 'POST', body: JSON.stringify({ status }) }))
  const remove = () => act(async () => {
    await request(token, endpoint(business.id, `quotations/${quotation.id}`), { method: 'DELETE' })
    close()
  })

  return <Modal title={`Quotation ${quotation.number}`}
    description={`${quotation.customerName} · valid until ${calendarDay(quotation.validUntil, { dateStyle: 'medium' })}`}
    className="receipt-dialog" onClose={close}>
    <div className="receipt-body">
      <div className="receipt-meta"><span className="metric-icon tint-teal"><ReceiptText size={18} /></span>
        <div><strong>{business.name}</strong>
          <small>{businessDate(quotation.createdAt, business.timeZone)}{branchName ? ` · ${branchName}` : ''}{warehouseName ? ` · ${warehouseName}` : ''}</small></div>
        <Status value={quotation.status} /></div>
      {contactLines.map((line) => <p className="receipt-customer" key={line}>{line}</p>)}
      <p className="receipt-customer"><strong>Customer</strong> {quotation.customerName}</p>
      {quotation.status === 'converted' && quotation.saleNumber &&
        <p className="receipt-customer">Converted to sale <strong>{quotation.saleNumber}</strong>.</p>}
      {quotation.status === 'expired' &&
        <p className="receipt-customer">This quotation has expired. Edit it to extend the validity date, or cancel it.</p>}
      <table className="data-table"><thead><tr><th>Product</th><th className="numeric">Qty</th>
        <th className="numeric">Unit price</th><th className="numeric">Total</th></tr></thead><tbody>
        {quotation.items.map((item) => <tr key={item.productId}>
          <td>{item.name}<small className="receipt-sku">{item.sku}
            {item.unitPrice !== item.currentPrice && ` · catalog now ${money(item.currentPrice, quotation.currency)}`}
            {item.status !== 'active' && ' · archived'}
            {` · ${quantity(item.sellableStock)} in stock`}</small></td>
          <td className="numeric">{quantity(item.quantity)}</td>
          <td className="numeric">{money(item.unitPrice, quotation.currency)}</td>
          <td className="numeric">{money(item.total, quotation.currency)}</td></tr>)}
      </tbody></table>
      <div className="receipt-totals">
        <div><span>Subtotal</span><span>{money(quotation.subtotal, quotation.currency)}</span></div>
        {quotation.discount !== '0.00' && <div><span>Discount</span><span>{money(`-${quotation.discount}`, quotation.currency)}</span></div>}
        {quotation.taxRateBps > 0 && <div><span>Sales tax ({(quotation.taxRateBps / 100).toFixed(2)}%)</span>
          <span>{money(quotation.tax, quotation.currency)}</span></div>}
      </div>
      <div className="receipt-total"><span>Total</span><strong>{money(quotation.total, quotation.currency)}</strong></div>
      {quotation.notes && <p className="receipt-customer">{quotation.notes}</p>}
      <p className="receipt-customer">This quotation is not a tax invoice. Prices are honored until the validity date; tax is charged at the checkout rate when converted.</p>
      {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
    </div>
    <div className="modal-actions">
      <button className="button" type="button" disabled={busy} onClick={close}>Close</button>
      {canWrite && (quotation.status === 'draft' || quotation.status === 'sent' || quotation.status === 'expired') &&
        <button className="button" type="button" disabled={busy} onClick={() => edit(quotation)}>Edit</button>}
      {canWrite && quotation.status === 'draft' &&
        <button className="button" type="button" disabled={busy} onClick={() => void setStatus('sent')}>Mark sent</button>}
      {canWrite && (quotation.status === 'draft' || quotation.status === 'sent') &&
        <button className="button" type="button" disabled={busy} onClick={() => void setStatus('accepted')}>Mark accepted</button>}
      {canWrite && ['draft', 'sent', 'accepted', 'expired'].includes(quotation.status) &&
        <button className="button button-danger" type="button" disabled={busy} onClick={() => void setStatus('cancelled')}>Cancel quotation</button>}
      {canWrite && (quotation.status === 'draft' || quotation.status === 'cancelled') &&
        <button className="button button-danger" type="button" disabled={busy} onClick={() => void remove()}>Delete</button>}
      {quotation.status === 'converted' && quotation.saleId && business.permissions.includes('sales.read') &&
        <button className="button" type="button" disabled={busy} onClick={() => setViewSale(true)}>View sale</button>}
      {canWrite && quotation.status === 'accepted' &&
        <button className="button button-primary" type="button" disabled={busy}
          onClick={() => convert(quotation)}>Convert to sale</button>}
      <PrintButton receiptText={printText} defaultPaper={business.receiptPaperWidth === 80 ? 80 : 58}>
        <Printer size={16} /> Print quotation</PrintButton>
    </div>
  </Modal>
}
