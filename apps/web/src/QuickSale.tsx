import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CircleDollarSign, Minus, Package, Plus, Search, ShoppingCart, Trash2, Zap } from 'lucide-react'
import { endpoint, money, quantity, request } from './api'
import type { Page, Product, SaleDetail, WorkspaceScope } from './api'
import { useSaleSync } from './SaleSync'
import { Receipt } from './Sales'
import { Empty, ErrorNotice, Skeleton } from './ui'
import type { CheckoutProduct } from './offline'
import { addOne, cartTotals, decimal, lineTotalMinor, quantityText, stepQuantity, tenderOptions, units } from './quick-sale'
import { pricePromotions, type ActivePromotion } from './promotions'

type Props = { token: string; scope: WorkspaceScope; online: boolean; onDirty: (dirty: boolean) => void }
type GridProduct = CheckoutProduct & { frequent?: boolean }
type Line = { product: GridProduct; quantityMilli: bigint }

// Quick Sale (Retail v1 Tier 2): the fastest cash path for rush periods.
// Tap frequent products, adjust quantity, tap a tender amount — the sale
// posts through the same submit() path as New POS Sale (identical stock,
// journal, receipt, and offline outbox behavior). Walk-in cash only; no
// discount, customer, split, or card handling here.
export function QuickSale({ token, scope, online, onDirty }: Props) {
  const { business, branch, warehouse } = scope
  const [query, setQuery] = useState('')
  const [cart, setCart] = useState<Line[]>([])
  const [quotedTaxRate, setQuotedTaxRate] = useState(business.taxRateBps)
  const [pending, setPending] = useState(false)
  const [receipt, setReceipt] = useState<SaleDetail | null>(null)
  const [changeDue, setChangeDue] = useState<bigint | null>(null)
  const [message, setMessage] = useState<{ text: string; review: boolean } | null>(null)
  const [error, setError] = useState<unknown>(null)
  const command = useRef({ key: '', id: '' })
  const { submit, offlineGrant, entries } = useSaleSync()
  const search = query.trim()
  const cashEnabled = (business.paymentMethods ?? ['cash']).includes('cash')

  const grid = useQuery({
    queryKey: ['quick-sale-products', business.id, branch.id, warehouse.id],
    queryFn: ({ signal }) => request<{ items: GridProduct[] }>(token,
      endpoint(business.id, 'quick-sale/products', { branchId: branch.id, warehouseId: warehouse.id, limit: 24 }), { signal }),
    enabled: online && cashEnabled,
  })
  const searched = useQuery({
    queryKey: ['sale-products', business.id, warehouse.id, search],
    queryFn: ({ signal }) => request<Page<Product>>(token,
      endpoint(business.id, 'products', { q: search, warehouseId: warehouse.id, limit: 24, status: 'active', forCheckout: 'true' }), { signal }),
    enabled: online && cashEnabled && search.length > 0,
  })
  const activePromotions = useQuery({
    queryKey: ['active-promotions', business.id],
    queryFn: ({ signal }) => request<{ items: ActivePromotion[] }>(token,
      endpoint(business.id, 'promotions/active'), { signal }),
    enabled: online && cashEnabled,
    staleTime: 30_000,
  })
  const offlineCatalog = !online && offlineGrant?.warehouseId === warehouse.id ? offlineGrant.catalog : undefined
  const queuedQuantities = new Map<string, bigint>()
  if (offlineCatalog) for (const entry of entries) {
    if (entry.state === 'resolved' || entry.command.warehouseId !== warehouse.id) continue
    for (const item of entry.command.items) {
      queuedQuantities.set(item.productId, (queuedQuantities.get(item.productId) ?? 0n) + units(item.quantity, 3))
    }
  }
  const offlineGrid = offlineCatalog?.slice(0, 24).map((item) => {
    const available = units(item.sellableStock ?? item.stock ?? '0', 3) - (queuedQuantities.get(item.id) ?? 0n)
    return { ...item, sellableStock: available <= 0n ? '0' : quantityText(available) }
  })
  const catalog: GridProduct[] | undefined = search
    ? (online ? searched.data?.items : offlineGrid?.filter((item) =>
      [item.name, item.sku, item.barcode].some((text) => text?.toLowerCase().includes(search.toLowerCase()))))
    : (online ? grid.data?.items : offlineGrid)

  const dirty = pending || cart.length > 0
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  function add(product: GridProduct) {
    if (units(product.sellableStock ?? product.stock ?? '0', 3) <= 0n) return
    if (!cart.length) setQuotedTaxRate(business.taxRateBps)
    setCart((current) => {
      const existing = current.find((line) => line.product.id === product.id)
      const next = addOne(existing?.quantityMilli ?? 0n, product.sellableStock ?? product.stock ?? '0')
      if (!existing) return [...current, { product, quantityMilli: next }]
      return current.map((line) => line.product.id === product.id ? { ...line, quantityMilli: next } : line)
    })
  }

  function step(line: Line, direction: 1 | -1) {
    const next = stepQuantity(line.quantityMilli, direction, line.product.sellableStock ?? line.product.stock ?? '0')
    setCart((current) => next <= 0n
      ? current.filter((row) => row.product.id !== line.product.id)
      : current.map((row) => row.product.id === line.product.id ? { ...row, quantityMilli: next } : row))
  }

  const taxRate = cart.length ? quotedTaxRate : business.taxRateBps
  const promotion = pricePromotions(
    cart.map((line) => ({
      productId: line.product.id, categoryId: line.product.categoryId ?? null,
      quantityMilli: line.quantityMilli, unitPriceMinor: units(line.product.price, 2),
      totalMinor: lineTotalMinor({ productId: line.product.id, price: line.product.price, quantityMilli: line.quantityMilli }),
    })),
    activePromotions.data?.items ?? [],
    { manualDiscountMinor: 0n, now: new Date() })
  const { subtotal, tax, total } = cartTotals(
    cart.map((line) => ({ productId: line.product.id, price: line.product.price, quantityMilli: line.quantityMilli })),
    taxRate, promotion.totalMinor)
  const staleRate = cart.length > 0 && quotedTaxRate !== business.taxRateBps
  const checkoutRestriction = business.checkoutAccess && (business.checkoutAccess.state !== 'active'
    ? `Checkout is ${business.checkoutAccess.state}. Contact your platform administrator.`
    : !online && !business.checkoutAccess.offline ? 'This subscription requires a connection to complete checkout.' : '')
  const canSubmit = cashEnabled && !checkoutRestriction && !pending && total > 0n && !staleRate && cart.length <= 100

  async function complete(tendered: bigint) {
    if (!canSubmit) return
    setPending(true)
    setError(null)
    setMessage(null)
    const body = {
      branchId: branch.id,
      warehouseId: warehouse.id,
      ...(taxRate > 0 ? { taxRateBps: taxRate } : {}),
      ...(promotion.totalMinor > 0n ? { promotionDiscount: decimal(promotion.totalMinor) } : {}),
      items: cart.map((line) => ({
        productId: line.product.id, quantity: quantityText(line.quantityMilli), unitPrice: line.product.price,
      })),
      payment: { method: 'cash' as const, amount: decimal(total) },
    }
    const key = JSON.stringify(body)
    if (command.current.key !== key) command.current = { key, id: crypto.randomUUID() }
    try {
      const result = await submit({ ...body, clientId: command.current.id })
      switch (result.kind) {
        case 'accepted':
          setChangeDue(tendered - total)
          setReceipt(result.receipt)
          break
        case 'retry':
          setMessage({ text: `${result.message} Change due: ${money(decimal(tendered - total), business.currency)}.`, review: false })
          break
        case 'review':
          setMessage({ text: result.message, review: true })
          break
      }
      setCart([])
      setQuery('')
      command.current = { key: '', id: '' }
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Zap size={14} /> Sales <span>/</span> Quick sale</p>
      <h1>Quick Sale</h1><p className="page-subtitle">{branch.name}<span className="light-dot" />{warehouse.name} · Cash only</p></div></div>
    {!cashEnabled && <p className="notice notice-error" role="status">
      Quick Sale is unavailable because cash payments are turned off in Settings → Payment Methods. Use New POS Sale instead.</p>}
    {checkoutRestriction && <p className="notice notice-error" role="status">{checkoutRestriction}</p>}
    {message && <div className={`notice ${message.review ? 'notice-error' : 'notice-success'}`} role="status">{message.text}</div>}
    {cashEnabled && <div className="checkout-grid">
      <article className="card checkout-products">
        <div className="card-heading"><div><h2>{search ? 'Search results' : 'Frequent products'}</h2>
          <p>Tap a product to add it. Grid shows this branch&apos;s most-sold items.</p></div></div>
        <div className="table-toolbar"><label className="search-control"><Search size={17} />
          <input aria-label="Find quick sale products" type="search" maxLength={120} value={query}
            onChange={(event) => setQuery(event.target.value)} placeholder="Search product, SKU, or barcode" /></label></div>
        {online && (search ? searched.isPending : grid.isPending) && <Skeleton className="table-skeleton" />}
        {online && grid.isError && !search &&
          <div className="panel-notice"><ErrorNotice error={grid.error} retry={() => void grid.refetch()} /></div>}
        {online && searched.isError && search &&
          <div className="panel-notice"><ErrorNotice error={searched.error} retry={() => void searched.refetch()} /></div>}
        {offlineCatalog && <p className="panel-notice text-sm">Offline: using the saved warehouse catalog. Sales queue on this device and sync when reconnected.</p>}
        {!online && !catalog && <p className="panel-notice text-sm">Reconnect to load quick sale products.</p>}
        {catalog?.length === 0 && <Empty title="No products found"
          description={search ? 'Try a different name, SKU, or barcode.' : 'Add products with stock, then they will appear here.'} />}
        {catalog && <div className="sale-product-grid quick-sale-grid">{catalog.map((product) => {
          const inCart = cart.find((line) => line.product.id === product.id)
          return <button type="button" className="sale-product" key={product.id}
            disabled={pending || Number(product.sellableStock ?? product.stock) <= 0} onClick={() => add(product)}>
            <span className="stock-icon"><Package size={16} /></span>
            <span><strong>{product.name}</strong>
              <small>{product.sku} · {quantity(product.sellableStock ?? product.stock ?? '0')} in stock{inCart ? ` · ${quantityText(inCart.quantityMilli)} in cart` : ''}</small></span>
            <span className="sale-product-price">{money(product.price, business.currency)}<Plus size={15} /></span>
          </button>
        })}</div>}
      </article>
      <article className="card checkout-cart">
        <div className="card-heading"><div className="heading-with-icon">
          <span className="metric-icon tint-indigo"><ShoppingCart size={17} /></span>
          <div><h2>Quick cart</h2><p>{cart.length} {cart.length === 1 ? 'product' : 'products'}</p></div></div></div>
        {cart.length ? <ul className="cart-lines">{cart.map((line) => <li key={line.product.id}>
          <div><strong>{line.product.name}</strong>
            <small>{money(line.product.price, business.currency)} each · {money(decimal(lineTotalMinor(
              { productId: line.product.id, price: line.product.price, quantityMilli: line.quantityMilli })), business.currency)}</small></div>
          <span className="quick-qty">
            <button className="icon-button" type="button" disabled={pending}
              aria-label={`Decrease ${line.product.name}`} onClick={() => step(line, -1)}><Minus size={15} /></button>
            <b>{quantityText(line.quantityMilli)}</b>
            <button className="icon-button" type="button" disabled={pending}
              aria-label={`Increase ${line.product.name}`} onClick={() => step(line, 1)}><Plus size={15} /></button>
          </span>
          <button className="icon-button" type="button" disabled={pending} aria-label={`Remove ${line.product.name}`}
            onClick={() => setCart((current) => current.filter((row) => row.product.id !== line.product.id))}>
            <Trash2 size={16} /></button>
        </li>)}</ul> : <Empty title="Cart is empty" description="Tap a frequent product to start." />}
        <div className="checkout-summary">
          {error ? <ErrorNotice error={error} /> : null}
          <div><span>Subtotal</span><b>{money(decimal(subtotal), business.currency)}</b></div>
          {promotion.applied.map((applied) => <div key={applied.promotionId}>
            <span>Promotion · {applied.name}</span>
            <b>{money(`-${decimal(applied.discountMinor)}`, business.currency)}</b></div>)}
          {taxRate > 0 && <div><span>Sales tax ({(taxRate / 100).toFixed(2)}%)</span><b>{money(decimal(tax), business.currency)}</b></div>}
          {staleRate && <>
            <p role="status">The checkout tax rate changed. Review the new total before recording payment.</p>
            <button type="button" className="button" disabled={pending}
              onClick={() => setQuotedTaxRate(business.taxRateBps)}>Use current tax rate</button>
          </>}
          <div><span>Total</span><strong>{money(decimal(total), business.currency)}</strong></div>
          <p className="page-subtitle">Tap the cash received to complete the sale.</p>
          <div className="quick-tender">
            {tenderOptions(total).map(({ tendered, change }) =>
              <button key={tendered.toString()} className="button button-primary" type="button"
                disabled={!canSubmit} onClick={() => void complete(tendered)}>
                <CircleDollarSign size={16} />
                {change === 0n ? `Exact ${money(decimal(tendered), business.currency)}`
                  : `${money(decimal(tendered), business.currency)} · change ${money(decimal(change), business.currency)}`}
              </button>)}
          </div>
          {pending && <p role="status">Saving sale…</p>}
        </div>
      </article>
    </div>}
    {receipt && <>
      {changeDue !== null && changeDue > 0n &&
        <div className="notice notice-success" role="status">Change due: {money(decimal(changeDue), business.currency)}</div>}
      <Receipt token={token} sale={receipt} scope={scope}
        onClose={() => { setReceipt(null); setChangeDue(null) }} />
    </>}
  </section>
}
