import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ChevronLeft, ChevronRight, CircleDollarSign, Package, Plus, Printer, ReceiptText, Search, ShoppingCart, Trash2, UserRound } from 'lucide-react'
import { businessDate, endpoint, money, quantity, request } from './api'
import type { Customer, Page, Product, Sale, SaleDetail, WorkspaceScope } from './api'
import { useSaleSync } from './SaleSync'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Props = { token: string; scope: WorkspaceScope }
type CartLine = { product: Product; quantity: string }

function units(value: string, depth: number) {
  const [whole = '0', decimals = ''] = value.split('.')
  return BigInt(whole) * (10n ** BigInt(depth)) + BigInt(decimals.padEnd(depth, '0'))
}

function cents(line: CartLine) {
  if (!/^\d{1,8}(\.\d{1,3})?$/.test(line.quantity)) return 0n
  return (units(line.quantity, 3) * units(line.product.price, 2) + 500n) / 1000n
}

function decimal(total: bigint) {
  return `${total / 100n}.${String(total % 100n).padStart(2, '0')}`
}

export function SaleCheckout({ token, scope, onDirty }: Props & { onDirty: (dirty: boolean) => void }) {
  const { business, branch, warehouse } = scope
  const [query, setQuery] = useState('')
  const [cart, setCart] = useState<CartLine[]>([])
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [chooseCustomer, setChooseCustomer] = useState(false)
  const [pending, setPending] = useState(false)
  const [receipt, setReceipt] = useState<SaleDetail | null>(null)
  const [message, setMessage] = useState<{ text: string; review: boolean } | null>(null)
  const [error, setError] = useState<unknown>(null)
  const command = useRef({ key: '', id: '' })
  const { submit } = useSaleSync()
  const products = useQuery({
    queryKey: ['sale-products', business.id, warehouse.id, query.trim()],
    queryFn: ({ signal }) => request<Page<Product>>(token, endpoint(business.id, 'products', { q: query.trim(), warehouseId: warehouse.id, limit: 24, status: 'active' }), { signal }),
  })

  const dirty = cart.length > 0 || customer !== null
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  function add(product: Product) {
    if (Number(product.stock ?? 0) <= 0) return
    setCart((current) => {
      const toUpdate = current.find((line) => line.product.id === product.id)
      if (!toUpdate) return [...current, { product, quantity: String(Math.min(1, Number(product.stock))) }]
      const amount = Math.min(Number(product.stock), Number(toUpdate.quantity || 0) + 1)
      return current.map((line) => line.product.id === product.id ? { ...line, quantity: String(amount) } : line)
    })
  }

  const total = cart.reduce((sum, line) => sum + cents(line), 0n)
  const hasInvalidLine = cart.some((line) => !/^\d{1,8}(\.\d{1,3})?$/.test(line.quantity) || Number(line.quantity) <= 0 || Number(line.quantity) > Number(line.product.stock ?? 0))

  async function checkout() {
    if (hasInvalidLine || total <= 0n || pending) return
    setPending(true)
    setError(null)
    setMessage(null)
    const body = {
      branchId: branch.id,
      warehouseId: warehouse.id,
      ...(customer ? { customerId: customer.id } : {}),
      items: cart.map((line) => ({ productId: line.product.id, quantity: line.quantity, unitPrice: line.product.price })),
      payment: { method: 'cash' as const, amount: decimal(total) },
    }
    const key = JSON.stringify(body)
    if (command.current.key !== key) command.current = { key, id: crypto.randomUUID() }
    try {
      const result = await submit({ ...body, clientId: command.current.id })
      switch (result.kind) {
        case 'accepted':
          setReceipt(result.receipt)
          break
        case 'retry':
          setMessage({ text: result.message, review: false })
          break
        case 'review':
          setMessage({ text: result.message, review: true })
          break
      }
      setCart([])
      setCustomer(null)
      command.current = { key: '', id: '' }
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ShoppingCart size={14} /> Sales <span>/</span> Point of sale</p><h1>New POS sale</h1><p className="page-subtitle">{branch.name}<span className="light-dot" />{warehouse.name}</p></div></div>
    {message && <div className={`notice ${message.review ? 'notice-error' : 'notice-success'}`} role="status">{message.text}</div>}
    <div className="checkout-grid">
      <article className="card checkout-products">
        <div className="card-heading"><div><h2>Product catalog</h2><p>Search, scan, or select an item to add it.</p></div></div>
        <div className="table-toolbar"><form className="checkout-search-form" onSubmit={(event) => {
          event.preventDefault()
          const match = products.data?.items.find((item) => item.barcode === query.trim() || item.sku.toLowerCase() === query.trim().toLowerCase())
          if (match && Number(match.stock) > 0) { add(match); setQuery('') }
        }}>
          <label className="search-control"><Search size={17} /><input aria-label="Find sale products" type="search" maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search product, SKU, or barcode" /></label>
        </form></div>
        {products.isPending && <Skeleton className="table-skeleton" />}
        {products.isError && <div className="panel-notice"><ErrorNotice error={products.error} retry={() => void products.refetch()} /></div>}
        {products.data && products.data.items.length === 0 && <Empty title="No products found" description="Try a different name, SKU, or barcode." />}
        {products.data && <div className="sale-product-grid">{products.data.items.map((product) => <button type="button" className="sale-product" key={product.id} disabled={pending || Number(product.stock) <= 0} onClick={() => add(product)}>
          <span className="stock-icon"><Package size={16} /></span><span><strong>{product.name}</strong><small>{product.sku} · {quantity(product.stock ?? '0')} in stock</small></span><span className="sale-product-price">{money(product.price, business.currency)}<Plus size={15} /></span>
        </button>)}</div>}
      </article>
      <article className="card checkout-cart">
        <div className="card-heading"><div className="heading-with-icon"><span className="metric-icon tint-indigo"><ShoppingCart size={17} /></span><div><h2>Sale cart</h2><p>{cart.length} {cart.length === 1 ? 'product' : 'products'}</p></div></div></div>
        <div className="checkout-customer">
          <div className="heading-with-icon"><UserRound size={16} /><strong>{customer?.name ?? 'Walk-in customer'}</strong></div>
          {business.permissions.includes('customers.read') && <button className="button button-sm" type="button"
            disabled={pending} onClick={() => setChooseCustomer(true)}>{customer ? 'Change customer' : 'Select customer'}</button>}
        </div>
        {cart.length ? <ul className="cart-lines">{cart.map((line) => <li key={line.product.id}>
          <div><strong>{line.product.name}</strong><small>{money(line.product.price, business.currency)} each</small></div>
          <label className="cart-quantity"><span className="sr-only">Quantity for {line.product.name}</span><input inputMode="decimal" disabled={pending} value={line.quantity} onChange={(event) => setCart((current) => current.map((row) => row.product.id === line.product.id ? { ...row, quantity: event.target.value } : row))} /></label>
          <button className="icon-button" type="button" disabled={pending} aria-label={`Remove ${line.product.name}`} onClick={() => setCart((current) => current.filter((row) => row.product.id !== line.product.id))}><Trash2 size={16} /></button>
        </li>)}</ul> : <Empty title="Cart is empty" description="Add products from the catalog to start a sale." />}
        <div className="checkout-summary">
          {hasInvalidLine && <p className="field-error">Enter a positive quantity within available stock.</p>}
          {error ? <ErrorNotice error={error} /> : null}
          <div><span>Total</span><strong>{money(decimal(total), business.currency)}</strong></div>
          <button className="button button-primary" type="button" disabled={pending || total <= 0n || hasInvalidLine} onClick={() => void checkout()}><CircleDollarSign size={17} />{pending ? 'Saving sale…' : 'Record cash payment'}</button>
        </div>
      </article>
    </div>
    {chooseCustomer && <CustomerPicker token={token} businessId={business.id} onClose={() => setChooseCustomer(false)}
      onSelect={(selected) => { setCustomer(selected); setChooseCustomer(false) }} />}
    {receipt && <Receipt sale={receipt} scope={scope} onClose={() => setReceipt(null)} />}
  </section>
}

function CustomerPicker({ token, businessId, onClose, onSelect }: {
  token: string; businessId: string; onClose: () => void; onSelect: (customer: Customer | null) => void
}) {
  const [query, setQuery] = useState('')
  const search = query.trim()
  const customers = useQuery({
    queryKey: ['customers', businessId, 'checkout', search],
    queryFn: ({ signal }) => request<Page<Customer>>(token, endpoint(businessId, 'customers', { q: search, limit: 10 }), { signal }),
    enabled: search.length >= 2,
  })
  return <Modal title="Select customer" description="Search for an active customer or continue as a walk-in." onClose={onClose}>
    <div className="global-search-content">
      <label className="search-control"><Search size={16} /><input type="search" aria-label="Find checkout customer"
        maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, phone, or email" /></label>
      {search.length >= 2 && customers.isPending && <Skeleton className="table-skeleton" />}
      {customers.isError && <ErrorNotice error={customers.error} retry={() => void customers.refetch()} />}
      {customers.data?.items.length === 0 && <Empty title="No active customers found" />}
      <div className="search-results">
        {customers.data?.items.map((customer) => <button key={customer.id} className="result-button" type="button" onClick={() => onSelect(customer)}>
          <UserRound size={16} /><span>{customer.name}{customer.phone && <small>{customer.phone}</small>}</span>
        </button>)}
      </div>
    </div>
    <div className="modal-actions"><button className="button" type="button" onClick={() => onSelect(null)}>Use walk-in customer</button></div>
  </Modal>
}

export function SalesHistory({ token, scope }: Props) {
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ReceiptText size={14} /> Sales <span>/</span> Transactions</p><h1>All sales</h1><p className="page-subtitle">Recorded sales for {scope.branch.name}</p></div></div>
    <SaleRecords token={token} scope={scope} />
  </section>
}

export function SaleRecords({ token, scope, customerId }: Props & { customerId?: string }) {
  const [page, setPage] = useState(1)
  const [saleId, setSaleId] = useState<string | null>(null)
  const { business, branch } = scope
  const branchId = customerId ? undefined : branch.id
  const history = useQuery({
    queryKey: ['sales', business.id, branchId, customerId, page],
    queryFn: ({ signal }) => request<Page<Sale>>(token, endpoint(business.id, 'sales', { branchId, customerId, page, limit: 20 }), { signal }),
  })
  const sale = useQuery({
    queryKey: ['sale', business.id, saleId],
    queryFn: ({ signal }) => request<SaleDetail>(token, endpoint(business.id, `sales/${saleId}`), { signal }),
    enabled: !!saleId,
  })
  const maxPages = Math.max(1, Math.ceil((history.data?.total ?? 0) / 20))

  return <>
    <article className="card">
      {customerId && <div className="card-heading"><h2>Purchase history</h2></div>}
      {history.isPending && <Skeleton className="table-skeleton" />}
      {history.isError && <div className="panel-notice"><ErrorNotice error={history.error} retry={() => void history.refetch()} /></div>}
      {history.data && history.data.items.length === 0 && <Empty title="No sales recorded" description="Completed transactions will appear here." />}
      {!!history.data?.items.length && <div className="table-scroll"><table className="data-table"><thead><tr><th>Invoice</th>{!customerId && <th>Customer</th>}<th>Date and time</th><th>Status</th><th className="numeric">Total</th></tr></thead><tbody>
        {history.data.items.map((item) => <tr key={item.id}><td><button className="text-button" type="button" onClick={() => setSaleId(item.id)}>{item.number}</button></td>{!customerId && <td>{item.customerName ?? 'Walk-in'}</td>}<td>{businessDate(item.createdAt, business.timeZone)}</td><td><Status value={item.status} /></td><td className="numeric">{money(item.total, item.currency ?? business.currency)}</td></tr>)}
      </tbody></table></div>}
      {history.data && <div className="table-footer"><span>{quantity(history.data.total)} {history.data.total === 1 ? 'sale' : 'sales'}</span><div>
        <button className="icon-button" type="button" aria-label="Previous sales page" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button><span>Page {page} of {maxPages}</span><button className="icon-button" type="button" aria-label="Next sales page" disabled={page >= maxPages} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button></div></div>}
    </article>
    {saleId && sale.data && <Receipt sale={sale.data} scope={scope} onClose={() => setSaleId(null)} />}
    {saleId && !sale.data && <Modal title="Sale receipt" description="Retrieve the recorded sale." onClose={() => setSaleId(null)}>
      <div className="panel-notice">{sale.isError ? <ErrorNotice error={sale.error} retry={() => void sale.refetch()} /> : <Skeleton className="table-skeleton" />}</div>
    </Modal>}
  </>
}

function Receipt({ sale, scope, onClose }: { sale: SaleDetail; scope: WorkspaceScope; onClose: () => void }) {
  const currency = sale.currency ?? scope.business.currency
  return <Modal title="Sale receipt" description={sale.number} className="receipt-dialog" onClose={onClose}>
    <div className="receipt-body">
      <div className="receipt-meta"><span className="metric-icon tint-teal"><CheckCircle2 size={18} /></span><div><strong>{scope.business.name}</strong><small>{businessDate(sale.createdAt, scope.business.timeZone)}</small></div><Status value={sale.status} /></div>
      <p className="receipt-customer"><strong>Customer</strong> {sale.customerName ?? 'Walk-in'}</p>
      <table className="data-table"><thead><tr><th>Product</th><th className="numeric">Qty</th><th className="numeric">Total</th></tr></thead><tbody>
        {sale.items.map((item) => <tr key={item.productId}><td>{item.name}<small className="receipt-sku">{item.sku}</small></td><td className="numeric">{quantity(item.quantity)}</td><td className="numeric">{money(item.total, currency)}</td></tr>)}
      </tbody></table>
      <div className="receipt-total"><span>Cash payment</span><strong>{money(sale.payment.amount, currency)}</strong></div>
    </div>
    <div className="modal-actions"><button className="button" type="button" onClick={onClose}>Close</button><button className="button button-primary" type="button" onClick={() => window.print()}><Printer size={16} /> Print receipt</button></div>
  </Modal>
}

export function Inventory({ token, scope, onDirty }: Props & { onDirty: (dirty: boolean) => void }) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [chosen, setChosen] = useState<Product | null>(null)
  const [received, setReceived] = useState('')
  const [amount, setAmount] = useState('1')
  const [error, setError] = useState<unknown>(null)
  const [pending, setPending] = useState(false)
  const command = useRef({ key: '', id: '' })
  const { business, warehouse } = scope
  const client = useQueryClient()
  const canReceive = business.permissions.includes('inventory.write')
  const products = useQuery({
    queryKey: ['stock-workspace', business.id, warehouse.id, query, page],
    queryFn: ({ signal }) => request<Page<Product>>(token, endpoint(business.id, 'products', { q: query, warehouseId: warehouse.id, status: 'active', page, limit: 20 }), { signal }),
  })
  const maxPages = Math.max(1, Math.ceil((products.data?.total ?? 0) / 20))
  useEffect(() => { onDirty(!!chosen) }, [chosen, onDirty])

  async function receive() {
    if (!chosen || pending) return
    setPending(true)
    setError(null)
    const key = `${chosen.id}:${amount}`
    if (key !== command.current.key) command.current = { key, id: crypto.randomUUID() }
    try {
      const result = await request<{ stock: string }>(token, endpoint(business.id, 'inventory/receipts'), { method: 'POST', body: JSON.stringify({
        warehouseId: warehouse.id, productId: chosen.id, quantity: amount, clientId: command.current.id,
      }) })
      setReceived(`Stock received for ${chosen.name}. Available stock is now ${quantity(result.stock)}.`)
      setChosen(null)
      command.current = { key: '', id: '' }
      void client.invalidateQueries({ queryKey: ['stock-workspace', business.id] })
      void client.invalidateQueries({ queryKey: ['products', business.id] })
      void client.invalidateQueries({ queryKey: ['sale-products', business.id] })
      void client.invalidateQueries({ queryKey: ['dashboard', business.id] })
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Package size={14} /> Inventory <span>/</span> Warehouse</p><h1>Current stock</h1><p className="page-subtitle">Available quantities in {warehouse.name}</p></div></div>
    {received && <div className="notice notice-success" role="status"><CheckCircle2 size={17} />{received}</div>}
    <article className="card catalog-card">
      <div className="table-toolbar"><label className="search-control"><Search size={17} /><input aria-label="Search stock" type="search" maxLength={120} value={query} onChange={(event) => { setQuery(event.target.value); setPage(1) }} placeholder="Find stock by name, SKU, or barcode" /></label></div>
      {products.isPending && <Skeleton className="table-skeleton" />}
      {products.isError && <div className="panel-notice"><ErrorNotice error={products.error} retry={() => void products.refetch()} /></div>}
      {products.data && products.data.items.length === 0 && <Empty title="No stock records found" description="Search for a different product." />}
      {!!products.data?.items.length && <div className="table-scroll"><table className="data-table"><thead><tr><th>Product</th><th>SKU</th><th className="numeric">In stock</th><th className="numeric">Reorder level</th>{canReceive && <th className="numeric">Action</th>}</tr></thead><tbody>
        {products.data.items.map((product) => <tr key={product.id}><td className="table-primary">{product.name}</td><td>{product.sku}</td><td className="numeric">{quantity(product.stock ?? '0')}</td><td className="numeric">{quantity(product.reorderLevel)}</td>{canReceive && <td className="numeric"><button className="button button-sm" type="button" onClick={() => { setError(null); setChosen(product); setAmount('1') }}><Plus size={15} /> Receive stock</button></td>}</tr>)}
      </tbody></table></div>}
      {products.data && <div className="table-footer"><span>{quantity(products.data.total)} {products.data.total === 1 ? 'product' : 'products'}</span><div>
        <button className="icon-button" type="button" aria-label="Previous stock page" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button><span>Page {page} of {maxPages}</span><button className="icon-button" type="button" aria-label="Next stock page" disabled={page >= maxPages} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button></div></div>}
    </article>
    {chosen && <Modal title="Receive stock" description={`${chosen.name} · ${warehouse.name}`} onClose={() => { if (!pending) setChosen(null) }}>
      <form onSubmit={(event) => { event.preventDefault(); void receive() }}>
        <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}<Field label="Quantity received"><input required inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,3})?" value={amount} onChange={(event) => setAmount(event.target.value)} /></Field></div>
        <div className="modal-actions"><button className="button" type="button" onClick={() => setChosen(null)} disabled={pending}>Cancel</button><button className="button button-primary" type="submit" disabled={pending || Number(amount) <= 0}>{pending ? 'Receiving…' : 'Receive stock'}</button></div>
      </form>
    </Modal>}
  </section>
}
