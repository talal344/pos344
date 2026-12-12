import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, ChevronLeft, ChevronRight, CircleDollarSign, Package, Plus, Printer, ReceiptText, ScanLine, Search, ShoppingCart, Trash2, UserRound } from 'lucide-react'
import { ApiError, businessDate, endpoint, money, paymentLabels, quantity, receiptContactLines, request, salePayments } from './api'
import type { Customer, Page, PaymentMethod, Product, Sale, SaleDetail, SalePayment, SalePaymentInput, WorkspaceScope } from './api'
import { useSaleSync } from './SaleSync'
import { PartialReturnForm, SaleReturnForm, SaleReturnReceipt } from './SaleReturns'
import { ReceiptEmail } from './ReceiptEmail'
import { Empty, ErrorNotice, Field, Modal, PrintButton, Skeleton, Status } from './ui'
import type { CheckoutProduct } from './offline'
import { hasAndroidScanner, scanAndroidBarcode } from './android'
import { pricePromotions, type ActivePromotion } from './promotions'

type Props = { token: string; scope: WorkspaceScope }
type CartLine = { product: CheckoutProduct; quantity: string }
type HeldOrder = { id: string; version: number; tableName: string; items: CartLine[] }
type HeldSummary = {
  id: string; branchId: string; warehouseId: string; customerId: string | null; customerName: string | null
  label: string | null; discount: string; createdAt: string; itemCount: number; totalQuantity: string
}
type HeldDetail = HeldSummary & {
  items: { productId: string; name: string; sku: string; barcode: string | null; categoryId: string | null; price: string
    quantity: string; stock: string; sellableStock: string; status: string }[]
}
type ResumedCart = { heldId: string; label: string | null; items: CartLine[]; customer: Customer | null; discount: string }
export type QuotationCart = {
  quotationId: string; number: string; items: CartLine[]; customer: Customer; discount: string
}
type SplitMethod = Exclude<PaymentMethod, 'on_account'>
type PaymentDraft = { id: string; method: SplitMethod; amount: string; reference: string }
const quantityPattern = /^\d{1,9}(\.\d{1,3})?$/
const amountPattern = /^\d{1,17}(\.\d{1,2})?$/
const referencePattern = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/
const maxPayments = 10
const maxMinor = 9_223_372_036_854_775_807n

function units(value: string, depth: number) {
  const [whole = '0', decimals = ''] = value.split('.')
  return BigInt(whole) * (10n ** BigInt(depth)) + BigInt(decimals.padEnd(depth, '0'))
}

function cents(line: CartLine) {
  if (!quantityPattern.test(line.quantity)) return 0n
  return (units(line.quantity, 3) * units(line.product.price, 2) + 500n) / 1000n
}

function decimal(total: bigint) {
  return `${total / 100n}.${String(total % 100n).padStart(2, '0')}`
}

function paymentDraft(method: SplitMethod): PaymentDraft {
  return { id: crypto.randomUUID(), method, amount: '', reference: '' }
}

function paymentDetails(method: PaymentMethod, amount: string, reference: string): SalePayment {
  return method === 'cash' || method === 'on_account' ? { method, amount } : { method, amount, reference: reference.trim() }
}

export function SaleCheckout({ token, scope, online, onDirty, heldOrder, onReceiptClose, resumedCart, onResumedDone, quotationCart }: Props & {
  online: boolean; onDirty: (dirty: boolean) => void; heldOrder?: HeldOrder; onReceiptClose?: () => void
  resumedCart?: ResumedCart; onResumedDone?: () => void; quotationCart?: QuotationCart
}) {
  const { business, branch, warehouse } = scope
  const client = useQueryClient()
  const [query, setQuery] = useState('')
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [cart, setCart] = useState<CartLine[]>(() => heldOrder?.items ?? quotationCart?.items ?? resumedCart?.items ?? [])
  const [customer, setCustomer] = useState<Customer | null>(() => quotationCart?.customer ?? resumedCart?.customer ?? null)
  const [chooseCustomer, setChooseCustomer] = useState(false)
  const [method, setMethod] = useState<PaymentMethod | 'split'>('cash')
  const [reference, setReference] = useState('')
  const [split, setSplit] = useState<PaymentDraft[]>([])
  const [discountInput, setDiscountInput] = useState(() => {
    const quoted = quotationCart?.discount ?? resumedCart?.discount
    return quoted && quoted !== '0.00' ? quoted : ''
  })
  const [holdLabel, setHoldLabel] = useState<string | null>(null)
  const [holding, setHolding] = useState(false)
  const [quotedTaxRate, setQuotedTaxRate] = useState(business.taxRateBps)
  const [pending, setPending] = useState(false)
  const [receipt, setReceipt] = useState<SaleDetail | null>(null)
  const [message, setMessage] = useState<{ text: string; review: boolean } | null>(null)
  const [error, setError] = useState<unknown>(null)
  const command = useRef({ key: '', id: '' })
  const { submit, refreshViews, offlineGrant, entries } = useSaleSync()
  // A converting quotation is locked to its quoted lines, customer, and
  // discount; only the payment is chosen here.
  const locked = !!heldOrder || !!quotationCart
  const search = query.trim()
  const products = useQuery({
    queryKey: ['sale-products', business.id, warehouse.id, search],
    queryFn: ({ signal }) => request<Page<Product>>(token, endpoint(business.id, 'products', { q: search, warehouseId: warehouse.id, limit: 24, status: 'active', forCheckout: 'true' }), { signal }),
    enabled: online && !locked,
  })
  const activePromotions = useQuery({
    queryKey: ['active-promotions', business.id],
    queryFn: ({ signal }) => request<{ items: ActivePromotion[] }>(token,
      endpoint(business.id, 'promotions/active'), { signal }),
    enabled: online,
    staleTime: 30_000,
  })
  const offlineCatalog = !online && offlineGrant?.warehouseId === warehouse.id ? offlineGrant.catalog : undefined
  const queryTerm = search.toLowerCase()
  const queuedQuantities = new Map<string, bigint>()
  if (offlineCatalog) for (const entry of entries) {
    if (entry.state === 'resolved' || entry.command.warehouseId !== warehouse.id) continue
    for (const item of entry.command.items) {
      queuedQuantities.set(item.productId, (queuedQuantities.get(item.productId) ?? 0n) + units(item.quantity, 3))
    }
  }
  const catalog = offlineCatalog
    ? offlineCatalog.filter((item) => [item.name, item.sku, item.barcode].some((text) => text?.toLowerCase().includes(queryTerm))).slice(0, 24).map((item) => {
      const available = units(item.sellableStock ?? item.stock ?? '0', 3) - (queuedQuantities.get(item.id) ?? 0n)
      return { ...item, sellableStock: available <= 0n ? '0' : `${available / 1000n}.${String(available % 1000n).padStart(3, '0')}` }
    }) : products.data?.items

  const dirty = pending || (!heldOrder && cart.length > 0) || customer !== null || reference.length > 0 || discountInput.length > 0 ||
    split.some((row) => row.amount !== '' || row.reference !== '')
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])

  async function scan() {
    setScanning(true)
    setScanError('')
    try {
      const barcode = await scanAndroidBarcode()
      if (barcode.length > 120) setScanError('This barcode exceeds the product search limit.')
      else if (barcode) setQuery(barcode)
    } catch (error) {
      const description = error instanceof Error ? error.message : ''
      if (!/cancel/i.test(description)) setScanError('Could not scan a barcode. Check the camera permission or enter the code manually.')
    } finally {
      setScanning(false)
    }
  }

  function clearReferences() {
    setReference('')
    setSplit((rows) => rows.map((row) => ({ ...row, reference: '' })))
  }

  function add(product: CheckoutProduct) {
    const available = units(product.sellableStock ?? product.stock ?? '0', 3)
    if (available <= 0n) return
    clearReferences()
    if (!cart.length) setQuotedTaxRate(business.taxRateBps)
    setCart((current) => {
      const toUpdate = current.find((line) => line.product.id === product.id)
      const next = 1000n + (toUpdate && quantityPattern.test(toUpdate.quantity) ? units(toUpdate.quantity, 3) : 0n)
      const amount = next < available ? next : available
      const quantity = `${amount / 1000n}.${String(amount % 1000n).padStart(3, '0')}`.replace(/\.?0+$/, '')
      if (!toUpdate) return [...current, { product, quantity }]
      return current.map((line) => line.product.id === product.id ? { ...line, quantity } : line)
    })
  }

  const subtotal = cart.reduce((sum, line) => sum + cents(line), 0n)
  const canDiscount = business.permissions.includes('sales.discount')
  const validDiscountAmount = discountInput === '' || amountPattern.test(discountInput)
  const discount = canDiscount && discountInput !== '' && validDiscountAmount ? units(discountInput, 2) : 0n
  const discountError = !validDiscountAmount ? 'Enter an amount with up to two decimal places.' :
    discount > 0n && discount >= subtotal ? 'The discount must be smaller than the subtotal.' : undefined
  // Promotions never stack on a quotation conversion.
  const promotion = quotationCart
    ? { totalMinor: 0n, applied: [] as Array<{ promotionId: string; name: string; discountMinor: bigint }> }
    : pricePromotions(
      cart.filter((line) => quantityPattern.test(line.quantity)).map((line) => ({
        productId: line.product.id, categoryId: line.product.categoryId ?? null,
        quantityMilli: units(line.quantity, 3), unitPriceMinor: units(line.product.price, 2),
        totalMinor: cents(line),
      })),
      activePromotions.data?.items ?? [],
      { manualDiscountMinor: discount, now: new Date() })
  const revenue = subtotal - discount - promotion.totalMinor
  const taxRate = cart.length ? quotedTaxRate : business.taxRateBps
  const tax = revenue > 0n ? (revenue * BigInt(taxRate) + 5000n) / 10_000n : 0n
  const total = revenue + tax
  const staleRate = cart.length > 0 && quotedTaxRate !== business.taxRateBps
  const unsupportedTotal = subtotal > maxMinor || total > maxMinor || cart.length > 100
  const hasInvalidLine = cart.some((line) => !quantityPattern.test(line.quantity) || units(line.quantity, 3) <= 0n ||
    (line.product.recipe && units(line.quantity, 3) % 1000n !== 0n) ||
    units(line.quantity, 3) > units(line.product.sellableStock ?? line.product.stock ?? '0', 3))
  const external = method !== 'cash'
  const enabledMethods = business.paymentMethods ?? Object.keys(paymentLabels)
  const splitMethods = (['cash', 'card', 'bank_transfer'] as SplitMethod[])
    .filter((value) => enabledMethods.includes(value))
  const canChargeAccount = business.permissions.includes('accounting.write') && business.permissions.includes('customers.read')
    && enabledMethods.includes('on_account')
  const validReference = referencePattern.test(reference.trim())
  const splitPaid = split.reduce((sum, row) => sum + (amountPattern.test(row.amount) ? units(row.amount, 2) : 0n), 0n)
  const splitKeys = split.filter((row) => row.method === 'cash' || row.reference.trim())
    .map((row) => row.method === 'cash' ? 'cash' : `${row.method}:${row.reference.trim()}`)
  const duplicatePayment = new Set(splitKeys).size !== splitKeys.length
  const validSplit = split.length >= 2 && !duplicatePayment && splitPaid === total && split.every((row) =>
    amountPattern.test(row.amount) && units(row.amount, 2) > 0n &&
    (row.method === 'cash' || referencePattern.test(row.reference.trim())))
  const validPayment = method === 'split' ? validSplit : method === 'on_account' ? canChargeAccount && customer !== null : validReference
  const checkoutRestriction = quotationCart && !online ? 'Reconnect to convert this quotation.'
    : quotationCart && discountInput !== '' && !canDiscount
      ? 'This quotation carries a discount your role cannot apply. Ask a manager to convert it.'
      : heldOrder && !online ? 'Reconnect to complete table checkout.' : business.checkoutAccess && (business.checkoutAccess.state !== 'active'
    ? `Checkout is ${business.checkoutAccess.state}. Contact your platform administrator.`
    : !online && !business.checkoutAccess.offline ? 'This subscription requires a connection to complete checkout.' : '')
  const canSubmit = !checkoutRestriction && !pending && total > 0n && !hasInvalidLine && !discountError && !staleRate && !unsupportedTotal &&
    (!external || (online && validPayment))

  async function checkout() {
    if (!canSubmit || ((external || locked) && !navigator.onLine)) return
    setPending(true)
    setError(null)
    setMessage(null)
    const payment: SalePaymentInput = method === 'split'
      ? { payments: split.map((row) => paymentDetails(row.method, decimal(units(row.amount, 2)), row.reference)) }
      : { payment: paymentDetails(method, decimal(total), reference) }
    const body = {
      branchId: branch.id,
      warehouseId: warehouse.id,
      ...(customer ? { customerId: customer.id } : {}),
      ...(discount > 0n ? { discount: decimal(discount) } : {}),
      ...(promotion.totalMinor > 0n ? { promotionDiscount: decimal(promotion.totalMinor) } : {}),
      ...(taxRate > 0 ? { taxRateBps: taxRate } : {}),
      ...(heldOrder ? { restaurantOrder: { id: heldOrder.id, version: heldOrder.version } } : {}),
      ...(quotationCart ? { quotationId: quotationCart.quotationId } : {}),
      items: cart.map((line) => ({ productId: line.product.id, quantity: line.quantity, unitPrice: line.product.price })),
      ...payment,
    }
    const key = JSON.stringify(body)
    if (command.current.key !== key) command.current = { key, id: crypto.randomUUID() }
    try {
      const sale = { ...body, clientId: command.current.id }
      const result = locked
        ? { kind: 'accepted' as const, receipt: await request<SaleDetail>(token, endpoint(business.id, 'sales'), {
          method: 'POST', body: JSON.stringify(sale), signal: AbortSignal.timeout(15_000),
        }) }
        : await submit(sale)
      if (heldOrder) {
        refreshViews()
        void client.invalidateQueries({ queryKey: ['restaurant-tables', business.id] })
      }
      if (quotationCart) {
        refreshViews()
        void client.invalidateQueries({ queryKey: ['quotations', business.id] })
      }
      if (resumedCart && result.kind !== 'review') {
        try {
          await request(token, endpoint(business.id, `held-transactions/${resumedCart.heldId}`), { method: 'DELETE' })
          void client.invalidateQueries({ queryKey: ['held-transactions', business.id] })
        } catch { /* The sale is recorded; a leftover held cart can be deleted from the list. */ }
      }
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
      setMethod('cash')
      setReference('')
      setSplit([])
      setDiscountInput('')
      command.current = { key: '', id: '' }
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'PROMOTION_CHANGED') {
        void client.invalidateQueries({ queryKey: ['active-promotions', business.id] })
      }
      if (locked && caught instanceof ApiError && caught.code === 'TAX_RATE_CHANGED') {
        void client.invalidateQueries({ queryKey: ['profile'] })
      }
      if (quotationCart && caught instanceof ApiError && caught.code.startsWith('QUOTATION_')) {
        void client.invalidateQueries({ queryKey: ['quotations', business.id] })
      }
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  async function holdCart() {
    if (holding || !cart.length || hasInvalidLine) return
    setHolding(true)
    setError(null)
    try {
      await request(token, endpoint(business.id, 'held-transactions'), {
        method: 'POST',
        body: JSON.stringify({
          branchId: branch.id, warehouseId: warehouse.id,
          ...(customer ? { customerId: customer.id } : {}),
          ...(holdLabel?.trim() ? { label: holdLabel.trim() } : {}),
          ...(discount > 0n ? { discount: decimal(discount) } : {}),
          items: cart.map((line) => ({ productId: line.product.id, quantity: line.quantity })),
        }),
      })
      if (resumedCart) {
        await request(token, endpoint(business.id, `held-transactions/${resumedCart.heldId}`), { method: 'DELETE' }).catch(() => undefined)
      }
      void client.invalidateQueries({ queryKey: ['held-transactions', business.id] })
      setCart([]); setCustomer(null); setDiscountInput(''); setReference(''); setSplit([]); setMethod('cash')
      setHoldLabel(null)
      setMessage({ text: 'Sale held. Start the next customer, then resume it from Held Transactions.', review: false })
      onResumedDone?.()
    } catch (caught) {
      setError(caught)
    } finally {
      setHolding(false)
    }
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ShoppingCart size={14} /> Sales <span>/</span> Point of sale</p><h1>{heldOrder ? `Checkout · ${heldOrder.tableName}` : quotationCart ? `Convert quotation · ${quotationCart.number}` : resumedCart ? `Resumed sale${resumedCart.label ? ` · ${resumedCart.label}` : ''}` : 'New POS sale'}</h1><p className="page-subtitle">{branch.name}<span className="light-dot" />{warehouse.name}</p></div></div>
    {checkoutRestriction && <p className="notice notice-error" role="status">{checkoutRestriction}</p>}
    {message && <div className={`notice ${message.review ? 'notice-error' : 'notice-success'}`} role="status">{message.text}</div>}
    <div className={locked ? undefined : 'checkout-grid'}>
      {!locked && <article className="card checkout-products">
        <div className="card-heading"><div><h2>Product catalog</h2><p>Search, scan, or select an item to add it.</p></div></div>
        <div className="table-toolbar"><form className="checkout-search-form" onSubmit={(event) => {
          event.preventDefault()
          const match = catalog?.find((item) => item.barcode === search || item.sku.toLowerCase() === queryTerm)
          if (!pending && match && Number(match.sellableStock ?? match.stock) > 0) { add(match); setQuery('') }
        }}>
          <label className="search-control"><Search size={17} /><input aria-label="Find sale products" type="search" maxLength={120} value={query}
            onChange={(event) => { setQuery(event.target.value); setScanError('') }} placeholder="Search product, SKU, or barcode" /></label>
          {hasAndroidScanner && <button className="button" type="button" disabled={pending || scanning}
            onClick={() => void scan()}><ScanLine size={16} />{scanning ? 'Scanning…' : 'Scan barcode'}</button>}
        </form></div>
        {scanError && <p className="field-error panel-notice" role="alert">{scanError}</p>}
        {online && products.isPending && <Skeleton className="table-skeleton" />}
        {online && products.isError && <div className="panel-notice"><ErrorNotice error={products.error} retry={() => void products.refetch()} /></div>}
        {offlineCatalog && <p className="panel-notice text-sm">Using the saved warehouse catalog. The server checks prices and stock when each sale syncs.</p>}
        {!online && !catalog && <p className="panel-notice text-sm">Reconnect to load this product search.</p>}
        {catalog?.length === 0 && <Empty title="No products found" description="Try a different name, SKU, or barcode." />}
        {catalog && <div className="sale-product-grid">{catalog.map((product) => <button type="button" className="sale-product" key={product.id} disabled={pending || Number(product.sellableStock ?? product.stock) <= 0} onClick={() => add(product)}>
          <span className="stock-icon"><Package size={16} /></span><span><strong>{product.name}</strong><small>{product.sku} · {quantity(product.sellableStock ?? product.stock ?? '0')} {product.recipe ? 'available to sell' : 'in stock'}</small></span><span className="sale-product-price">{money(product.price, business.currency)}<Plus size={15} /></span>
        </button>)}</div>}
      </article>}
      <article className="card checkout-cart">
        <div className="card-heading"><div className="heading-with-icon"><span className="metric-icon tint-indigo"><ShoppingCart size={17} /></span><div><h2>Sale cart</h2><p>{cart.length} {cart.length === 1 ? 'product' : 'products'}</p></div></div></div>
        <div className="checkout-customer">
          <div className="heading-with-icon"><UserRound size={16} /><strong>{customer?.name ?? 'Walk-in customer'}</strong></div>
          {!quotationCart && business.permissions.includes('customers.read') && <button className="button button-sm" type="button"
            disabled={pending} onClick={() => setChooseCustomer(true)}>{customer ? 'Change customer' : 'Select customer'}</button>}
        </div>
        {cart.length ? <ul className="cart-lines">{cart.map((line) => <li key={line.product.id}>
          <div><strong>{line.product.name}</strong><small>{money(line.product.price, business.currency)} each</small></div>
          <label className="cart-quantity"><span className="sr-only">Quantity for {line.product.name}</span><input inputMode="decimal" disabled={pending} readOnly={locked} value={line.quantity} onChange={(event) => {
            clearReferences()
            setCart((current) => current.map((row) => row.product.id === line.product.id ? { ...row, quantity: event.target.value } : row))
          }} /></label>
          {!locked && <button className="icon-button" type="button" disabled={pending} aria-label={`Remove ${line.product.name}`} onClick={() => {
            clearReferences()
            setCart((current) => current.filter((row) => row.product.id !== line.product.id))
          }}><Trash2 size={16} /></button>}
        </li>)}</ul> : <Empty title="Cart is empty" description="Add products from the catalog to start a sale." />}
        <div className="checkout-summary">
          {hasInvalidLine && <p className="field-error">{quotationCart ? 'Some quoted items do not have enough stock in this warehouse. Receive stock or cancel the quotation.' : heldOrder ? 'Some items are unavailable. Review stock or update the saved table order.' : 'Check available stock and use whole quantities for recipe items.'}</p>}
          {quotationCart && <p className="page-subtitle">Quoted prices are honored until the validity date. Promotions do not apply to this conversion; tax uses the current checkout rate.</p>}
          {unsupportedTotal && <p className="field-error">This sale exceeds the supported amount or 100 product lines.</p>}
          {error ? <ErrorNotice error={error} /> : null}
          <div><span>Subtotal</span><b>{money(decimal(subtotal), business.currency)}</b></div>
          {canDiscount && <Field label={`Discount (${business.currency})`} error={discountError}>
            <input value={discountInput} inputMode="decimal" maxLength={20} placeholder="0.00" disabled={pending}
              readOnly={!!quotationCart}
              onChange={(event) => { setDiscountInput(event.target.value); clearReferences() }} />
          </Field>}
          {promotion.applied.map((applied) => <div key={applied.promotionId}>
            <span>Promotion · {applied.name}</span>
            <b>{money(`-${decimal(applied.discountMinor)}`, business.currency)}</b></div>)}
          {taxRate > 0 && <div><span>Sales tax ({(taxRate / 100).toFixed(2)}%)</span><b>{money(decimal(tax), business.currency)}</b></div>}
          {staleRate && <>
            <p role="status">The checkout tax rate changed. Review the new total before recording payment.</p>
            <button type="button" className="button" disabled={pending} onClick={() => {
              setQuotedTaxRate(business.taxRateBps)
              clearReferences()
            }}>Use current tax rate</button>
          </>}
          <div><span>Total</span><strong>{discountError ? '—' : money(decimal(total), business.currency)}</strong></div>
          <Field label="Payment method">
            <select value={method} disabled={pending} onChange={(event) => {
              const next = event.target.value as PaymentMethod | 'split'
              setMethod(next)
              setReference('')
              setSplit(next === 'split' ? [paymentDraft('cash'), paymentDraft(splitMethods.find((value) => value !== 'cash') ?? 'cash')] : [])
            }}>
              {Object.entries(paymentLabels)
                .filter(([value]) => enabledMethods.includes(value) && (value !== 'on_account' || canChargeAccount))
                .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              {splitMethods.length >= 2 && <option value="split">Split payment</option>}
            </select>
          </Field>
          {method === 'split' && <SplitPayments rows={split} setRows={setSplit} disabled={pending} online={online} methods={splitMethods}
            remaining={total - splitPaid} duplicate={duplicatePayment} currency={business.currency} />}
          {method === 'on_account' && <p className="page-subtitle">{online
            ? 'Select a customer to charge this sale to their account.' : 'Reconnect to record a credit sale.'}</p>}
          {(method === 'card' || method === 'bank_transfer') && <>
            <Field label="Payment reference" error={reference.length > 0 && !validReference ? 'Use letters, digits, dots, slashes, underscores, or hyphens. Start with a letter or digit.' : undefined}>
              <input value={reference} maxLength={64} onChange={(event) => setReference(event.target.value)}
                disabled={pending} autoComplete="off" aria-describedby="payment-reference-help" />
            </Field>
            <p className="page-subtitle" id="payment-reference-help">
              {online ? 'Verify the full payment externally and enter its transaction reference. Keep card and bank account details private.' : 'Reconnect to record a card or bank transfer payment.'}
            </p>
          </>}
          <button className="button button-primary" type="button" disabled={!canSubmit} onClick={() => void checkout()}>
            <CircleDollarSign size={17} />{pending ? 'Saving sale…' : method === 'split' ? 'Record split payment'
              : method === 'on_account' ? 'Charge customer account' : `Record ${paymentLabels[method].toLowerCase()} payment`}
          </button>
          {!locked && <button className="button" type="button"
            disabled={pending || holding || !online || cart.length === 0 || hasInvalidLine}
            title={online ? 'Park this cart and start a fresh sale' : 'Reconnect to hold a sale'}
            onClick={() => setHoldLabel(resumedCart?.label ?? '')}>
            Hold sale
          </button>}
        </div>
      </article>
    </div>
    {holdLabel !== null && <Modal title="Hold this sale" description="The cart is parked for this branch. Nothing is charged and stock does not change until the sale is completed."
      onClose={() => { if (!holding) setHoldLabel(null) }}>
      <form onSubmit={(event) => { event.preventDefault(); void holdCart() }}>
        <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
          <Field label="Label (optional)"><input value={holdLabel} maxLength={120} autoFocus
            placeholder="Customer name or note" onChange={(event) => setHoldLabel(event.target.value)} /></Field></div>
        <div className="modal-actions"><button className="button" type="button" disabled={holding}
          onClick={() => setHoldLabel(null)}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={holding}>{holding ? 'Holding…' : 'Hold sale'}</button></div>
      </form>
    </Modal>}
    {chooseCustomer && <CustomerPicker token={token} businessId={business.id} onClose={() => setChooseCustomer(false)}
      onSelect={(selected) => { setCustomer(selected); setChooseCustomer(false) }} />}
    {receipt && <Receipt token={token} sale={receipt} scope={scope} onClose={() => { setReceipt(null); onReceiptClose?.() }} />}
  </section>
}

function SplitPayments({ rows, setRows, disabled, online, remaining, duplicate, currency, methods }: {
  rows: PaymentDraft[]; setRows: (rows: PaymentDraft[]) => void; disabled: boolean; online: boolean
  remaining: bigint; duplicate: boolean; currency: string; methods: SplitMethod[]
}) {
  function change(id: string, update: Partial<Omit<PaymentDraft, 'id'>>) {
    setRows(rows.map((row) => row.id === id ? { ...row, ...update } : row))
  }

  return <>
    <fieldset className="split-payments" disabled={disabled}>
      <legend>Payments</legend>
      {rows.map((row, index) => {
        const label = `Payment ${index + 1}`
        return <div className="split-payment" key={row.id}>
          <Field label={`${label} method`}>
            <select value={row.method} onChange={(event) => change(row.id, { method: event.target.value as SplitMethod, reference: '' })}>
              {methods.map((value) => <option key={value} value={value}>{paymentLabels[value]}</option>)}
            </select>
          </Field>
          <Field label={`${label} amount`} error={row.amount && (!amountPattern.test(row.amount) || units(row.amount, 2) === 0n)
            ? 'Enter a positive amount with up to two decimal places.' : undefined}>
            <input value={row.amount} inputMode="decimal" maxLength={20} placeholder="0.00"
              onChange={(event) => change(row.id, { amount: event.target.value, reference: '' })} />
          </Field>
          {rows.length > 2 && <button className="icon-button split-payment-remove" type="button" aria-label={`Remove payment ${index + 1}`}
            onClick={() => setRows(rows.filter(({ id }) => id !== row.id))}><Trash2 size={16} /></button>}
          {row.method !== 'cash' && <Field wide label={`${label} reference`}
            error={row.reference && !referencePattern.test(row.reference.trim()) ? 'Enter a valid transaction reference.' : undefined}>
            <input value={row.reference} maxLength={64} autoComplete="off" onChange={(event) => change(row.id, { reference: event.target.value })} />
          </Field>}
        </div>
      })}
      <button className="button button-sm" type="button" disabled={rows.length >= maxPayments}
        onClick={() => setRows([...rows, paymentDraft(methods.find((value) => value !== 'cash') ?? 'cash')])}><Plus size={15} /> Add payment</button>
    </fieldset>
    <div><span>{remaining < 0n ? 'Over by' : 'Remaining to allocate'}</span>
      <b>{money(decimal(remaining < 0n ? -remaining : remaining), currency)}</b></div>
    {duplicate && <p className="field-error">Use one cash payment and a distinct reference for each payment of the same method.</p>}
    <p className="page-subtitle">{online ? 'Confirm each noncash amount externally and enter only its transaction reference.' : 'Reconnect to record a split payment.'}</p>
  </>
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
    {saleId && <SaleReceiptLookup key={saleId} token={token} scope={scope} saleId={saleId} onClose={() => setSaleId(null)} />}
  </>
}

export function SaleReceiptLookup({ token, scope, saleId, onClose }: Props & { saleId: string; onClose: () => void }) {
  const [returning, setReturning] = useState<'full' | 'partial'>()
  const [returnId, setReturnId] = useState<string | null>(null)
  const { business } = scope
  const sale = useQuery({
    queryKey: ['sale', business.id, saleId],
    queryFn: ({ signal }) => request<SaleDetail>(token, endpoint(business.id, `sales/${saleId}`), { signal }),
  })
  if (returnId) return <SaleReturnReceipt token={token} scope={scope} returnId={returnId} close={() => setReturnId(null)} />
  if (sale.isError || !sale.data) return <Modal title="Sale receipt" description="Retrieve the recorded sale." onClose={onClose}>
    <div className="panel-notice">{sale.isError ? <ErrorNotice error={sale.error} retry={() => void sale.refetch()} /> : <Skeleton className="table-skeleton" />}</div>
  </Modal>

  const receipt = sale.data
  const canReturn = business.permissions.includes('sales.return')
  if (returning && canReturn) {
    const ReturnForm = returning === 'full' ? SaleReturnForm : PartialReturnForm
    return <ReturnForm token={token} scope={scope} sale={receipt}
      close={() => setReturning(undefined)} saved={(id) => { setReturning(undefined); setReturnId(id) }} />
  }
  return <Receipt token={token} sale={receipt} scope={scope} onClose={onClose}
    returnSale={canReturn && receipt.status === 'completed' ? () => setReturning('full') : undefined}
    partialReturn={canReturn && ['completed', 'partially_returned'].includes(receipt.status) ? () => setReturning('partial') : undefined}
    viewReturn={receipt.returnId ? () => setReturnId(receipt.returnId ?? null) : undefined} />
}

export function Receipt({ token, sale, scope, onClose, returnSale, partialReturn, viewReturn }: {
  token: string; sale: SaleDetail; scope: WorkspaceScope; onClose: () => void; returnSale?: () => void; partialReturn?: () => void; viewReturn?: () => void
}) {
  const currency = sale.currency ?? scope.business.currency
  const payments = salePayments(sale)
  const single = payments.length === 1 ? payments[0] : undefined
  const contactLines = receiptContactLines(scope.business)
  const receiptText = [scope.business.name,
    ...(scope.business.receiptHeader ? [scope.business.receiptHeader] : []), ...contactLines,
    `Sale ${sale.number}`, businessDate(sale.createdAt, scope.business.timeZone),
    `Customer: ${sale.customerName ?? 'Walk-in'}`, `Status: ${sale.status.replaceAll('_', ' ')}`, '',
    ...sale.items.flatMap((item) => [item.name, `${item.sku} · ${quantity(item.quantity)} · ${money(item.total, currency)}`,
      ...(sale.tracking ?? []).filter((tag) => tag.productId === item.productId).map((tag) =>
        `${tag.kind === 'serial' ? 'Serial' : 'Batch'} ${tag.code}${tag.batch ? ` · Batch ${tag.batch}` : ''} · ${quantity(tag.quantity)}`)]),
    '', `Subtotal: ${money(sale.subtotal, currency)}`,
    ...(sale.discount === '0.00' ? [] : [`Discount: ${money(`-${sale.discount}`, currency)}`]),
    ...(sale.promotions ?? []).map((promotion) => `Promotion · ${promotion.name}: ${money(`-${promotion.discount}`, currency)}`),
    ...(sale.taxRateBps === 0 ? [] : [`Sales tax (${sale.taxRateBps / 100}%): ${money(sale.tax, currency)}`]),
    `Total: ${money(sale.total, currency)}`,
    ...payments.map(({ method, amount, reference }) => `${paymentLabels[method]}: ${money(amount, currency)}${reference ? ` · Ref ${reference}` : ''}`),
    ...(scope.business.receiptFooter ? ['', scope.business.receiptFooter] : []),
  ].join('\n')
  return <Modal title="Sale receipt" description={sale.number} className="receipt-dialog" onClose={onClose}>
    <div className="receipt-body">
      <div className="receipt-meta"><span className="metric-icon tint-teal"><CheckCircle2 size={18} /></span><div><strong>{scope.business.name}</strong><small>{businessDate(sale.createdAt, scope.business.timeZone)}</small></div><Status value={sale.status} /></div>
      {scope.business.receiptHeader && <p className="receipt-customer">{scope.business.receiptHeader}</p>}
      {contactLines.map((line) => <p className="receipt-customer" key={line}>{line}</p>)}
      <p className="receipt-customer"><strong>Customer</strong> {sale.customerName ?? 'Walk-in'}</p>
      <table className="data-table"><thead><tr><th>Product</th><th className="numeric">Qty</th><th className="numeric">Line subtotal</th></tr></thead><tbody>
        {sale.items.map((item) => <tr key={item.productId}><td>{item.name}<small className="receipt-sku">{item.sku}</small>
          {sale.tracking?.filter((tag) => tag.productId === item.productId).map((tag) =>
            <small className="receipt-sku" key={`${tag.kind}:${tag.code}`}>{tag.kind === 'serial' ? 'Serial' : 'Batch'} {tag.code}
              {tag.batch && ` · Batch ${tag.batch}`}{tag.kind === 'batch' && ` · ${quantity(tag.quantity)}`}</small>)}
        </td><td className="numeric">{quantity(item.quantity)}</td><td className="numeric">{money(item.total, currency)}</td></tr>)}
      </tbody></table>
      <div className="receipt-totals">
        <div><span>Subtotal</span><span>{money(sale.subtotal, currency)}</span></div>
        {sale.discount !== '0.00' && <div><span>Discount</span><span>{money(`-${sale.discount}`, currency)}</span></div>}
        {(sale.promotions ?? []).map((promotion) => <div key={promotion.promotionId}>
          <span>Promotion · {promotion.name}</span><span>{money(`-${promotion.discount}`, currency)}</span></div>)}
        {sale.taxRateBps > 0 && <div><span>Sales tax ({(sale.taxRateBps / 100).toFixed(2)}%)</span><span>{money(sale.tax, currency)}</span></div>}
      </div>
      {!single && <div className="receipt-totals" aria-label="Payment breakdown">
        {payments.map(({ method, amount, reference }) => <div key={`${method}:${reference ?? ''}`}>
          <span><span>{paymentLabels[method]} payment</span>{reference && <small className="receipt-payment-reference">Reference {reference}</small>}</span>
          <span>{money(amount, currency)}</span>
        </div>)}
      </div>}
      <div className="receipt-total"><span>{single?.method === 'on_account' ? 'Charged to account'
        : single ? `${paymentLabels[single.method]} payment` : 'Total paid'}</span><strong>{money(sale.total, currency)}</strong></div>
      {single?.reference && <p className="receipt-customer"><strong>Payment reference</strong> {single.reference}</p>}
      {scope.business.receiptFooter && <p className="receipt-customer">{scope.business.receiptFooter}</p>}
    </div>
    {scope.business.permissions.includes('sales.write') && scope.business.permissions.includes('sales.read') &&
      <ReceiptEmail token={token} businessId={scope.business.id} saleId={sale.id} />}
    <div className="modal-actions"><button className="button" type="button" onClick={onClose}>Close</button>
      {returnSale && <button className="button" type="button" onClick={returnSale}>Record full return</button>}
      {partialReturn && <button className="button" type="button" onClick={partialReturn}>Record partial return</button>}
      {viewReturn && <button className="button" type="button" onClick={viewReturn}>View return</button>}
      <PrintButton receiptText={receiptText} defaultPaper={scope.business.receiptPaperWidth === 80 ? 80 : 58}><Printer size={16} /> Print receipt</PrintButton></div>
  </Modal>
}

export function Inventory({ token, scope, onDirty, view = 'stock' }: Props & {
  onDirty: (dirty: boolean) => void; view?: 'stock' | 'opening-stock' | 'stock-low' | 'stock-empty'
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [chosen, setChosen] = useState<Product | null>(null)
  const [received, setReceived] = useState('')
  const [amount, setAmount] = useState('1')
  const [error, setError] = useState<unknown>(null)
  const [pending, setPending] = useState(false)
  const command = useRef({ key: '', id: '' })
  const { business, warehouse } = scope
  const stock = view === 'stock-low' ? 'low' : view === 'stock-empty' ? 'empty' : undefined
  const heading = stock === 'low' ? 'Low stock alerts' : stock === 'empty' ? 'Out of stock' : view === 'opening-stock' ? 'Opening stock' : 'Current stock'
  const client = useQueryClient()
  const canReceive = business.permissions.includes('inventory.write')
  const products = useQuery({
    queryKey: ['stock-workspace', business.id, warehouse.id, query, page, stock],
    queryFn: ({ signal }) => request<Page<Product>>(token, endpoint(business.id, 'products', { q: query, warehouseId: warehouse.id, status: 'active', page, limit: 20, stock }), { signal }),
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
      void client.invalidateQueries({ queryKey: ['phase3', business.id] })
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Package size={14} /> Inventory <span>/</span> Warehouse</p><h1>{heading}</h1><p className="page-subtitle">Available quantities in {warehouse.name}</p></div></div>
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

export function HeldTransactions({ token, scope, online, onDirty }: Props & {
  online: boolean; onDirty: (dirty: boolean) => void
}) {
  const { business, branch, warehouse } = scope
  const client = useQueryClient()
  const [resumed, setResumed] = useState<ResumedCart | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)
  const held = useQuery({
    queryKey: ['held-transactions', business.id, branch.id],
    queryFn: ({ signal }) => request<{ items: HeldSummary[] }>(token,
      endpoint(business.id, 'held-transactions', { branchId: branch.id }), { signal }),
    enabled: online,
  })
  useEffect(() => { onDirty(resumed !== null) }, [resumed, onDirty])

  async function resume(summary: HeldSummary) {
    if (busyId) return
    setBusyId(summary.id)
    setError(null)
    try {
      const detail = await request<HeldDetail>(token, endpoint(business.id, `held-transactions/${summary.id}`))
      setResumed({
        heldId: detail.id,
        label: detail.label,
        discount: detail.discount,
        customer: detail.customerId && detail.customerName ? {
          id: detail.customerId, name: detail.customerName, phone: null, email: null,
          address: null, taxNumber: null, notes: null, status: 'active', version: 1,
        } : null,
        items: detail.items.filter((item) => item.status === 'active').map((item) => ({
          quantity: item.quantity.replace(/\.?0+$/, ''),
          product: {
            id: item.productId, name: item.name, sku: item.sku, barcode: item.barcode, categoryId: item.categoryId,
            price: item.price, stock: item.stock, sellableStock: item.sellableStock,
          },
        })),
      })
      const unavailable = detail.items.filter((item) => item.status !== 'active')
      if (unavailable.length) {
        setError(new Error(`Removed unavailable items: ${unavailable.map((item) => item.name).join(', ')}.`))
      }
    } catch (caught) {
      setError(caught)
    } finally {
      setBusyId(null)
    }
  }

  async function remove(summary: HeldSummary) {
    if (busyId) return
    setBusyId(summary.id)
    setError(null)
    try {
      await request(token, endpoint(business.id, `held-transactions/${summary.id}`), { method: 'DELETE' })
      void client.invalidateQueries({ queryKey: ['held-transactions', business.id] })
    } catch (caught) {
      setError(caught)
    } finally {
      setBusyId(null)
    }
  }

  if (resumed) return <>
    {error ? <div className="notice notice-error" role="status">{error instanceof Error ? error.message : 'Some items were unavailable.'}</div> : null}
    <SaleCheckout key={resumed.heldId} token={token} scope={scope} online={online} onDirty={onDirty}
      resumedCart={resumed} onResumedDone={() => setResumed(null)} />
    <div className="modal-actions"><button className="button" type="button" onClick={() => setResumed(null)}>
      Back to held transactions</button></div>
  </>

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ReceiptText size={14} /> Sales <span>/</span> Transactions</p>
      <h1>Held transactions</h1><p className="page-subtitle">Parked carts for {branch.name} · {warehouse.name}</p></div></div>
    {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
    {!online && <p className="panel-notice text-sm">Reconnect to view held transactions.</p>}
    <article className="card">
      {online && held.isPending && <Skeleton className="table-skeleton" />}
      {held.isError && <div className="panel-notice"><ErrorNotice error={held.error} retry={() => void held.refetch()} /></div>}
      {held.data && held.data.items.length === 0 &&
        <Empty title="No held transactions" description="Use Hold sale at checkout to park a cart and serve the next customer." />}
      {!!held.data?.items.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Label</th><th>Customer</th><th>Held at</th><th className="numeric">Items</th>
          <th className="numeric">Quantity</th><th className="numeric">Discount</th><th className="numeric">Action</th></tr></thead>
        <tbody>{held.data.items.map((item) => <tr key={item.id}>
          <td className="table-primary">{item.label ?? 'Held sale'}</td>
          <td>{item.customerName ?? 'Walk-in'}</td>
          <td>{businessDate(item.createdAt, business.timeZone)}</td>
          <td className="numeric">{item.itemCount}</td>
          <td className="numeric">{quantity(item.totalQuantity)}</td>
          <td className="numeric">{item.discount === '0.00' ? '—' : money(item.discount, business.currency)}</td>
          <td className="numeric">
            <button className="button button-sm" type="button" disabled={busyId !== null}
              onClick={() => void resume(item)}>{busyId === item.id ? 'Opening…' : 'Resume'}</button>{' '}
            <button className="button button-sm" type="button" disabled={busyId !== null}
              onClick={() => void remove(item)}>Delete</button>
          </td>
        </tr>)}</tbody></table></div>}
    </article>
  </section>
}
