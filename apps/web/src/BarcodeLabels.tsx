import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { Printer, Search, Tags } from 'lucide-react'
import { endpoint, localDay, money, request, type WorkspaceScope } from './api'
import { isAndroidApp } from './android'
import {
  encodeCode128, expandLabels, isEncodableBarcode, labelBarcodeValue, labelSizes,
  labelsPerPage, maxLabelsPerPrint, maxLabelsPerProduct, paginateLabels, type LabelSize,
} from './barcode'
import { Empty, ErrorNotice, Field, Skeleton } from './ui'

type LabelProduct = { name: string; sku: string; barcode: string | null; price: string; status: string }
export type LabelView = 'barcode-labels' | 'price-list'

function useLabelProducts(token: string, businessId: string) {
  return useQuery({
    queryKey: ['label-products', businessId],
    queryFn: () => request<LabelProduct[]>(token, endpoint(businessId, 'products/export', { status: 'active' })),
  })
}

function BarcodeSvg({ value }: { value: string }) {
  const encoded = useMemo(() => {
    try { return encodeCode128(value) } catch { return null }
  }, [value])
  if (!encoded) return null
  const quiet = 10
  let x = quiet
  const bars = encoded.runs.flatMap((run) => {
    const rect = run.bar ? <rect key={x} x={x} y={0} width={run.width} height={40} /> : null
    x += run.width
    return rect ? [rect] : []
  })
  return <svg className="label-barcode" viewBox={`0 0 ${encoded.modules + quiet * 2} 40`} preserveAspectRatio="none"
    role="img" aria-label={`Barcode ${value}`}>{bars}</svg>
}

function Label({ product, businessName, currency, showPrice, showBusiness }: {
  product: LabelProduct; businessName: string; currency: string; showPrice: boolean; showBusiness: boolean
}) {
  const value = labelBarcodeValue(product)
  return <div className="barcode-label">
    {showBusiness && <span className="label-business">{businessName}</span>}
    <span className="label-name">{product.name}</span>
    {showPrice && <span className="label-price">{money(product.price, currency)}</span>}
    <BarcodeSvg value={value} />
    <span className="label-code">{value}{value !== product.sku ? ` · SKU ${product.sku}` : ''}</span>
  </div>
}

async function printDocument() {
  if (window.posDesktop) await window.posDesktop.printDocument()
  else window.print()
}

function BarcodeLabelPrinting({ token, scope: { business } }: { token: string; scope: WorkspaceScope }) {
  const products = useLabelProducts(token, business.id)
  const [search, setSearch] = useState('')
  const [quantities, setQuantities] = useState<Record<string, number>>({})
  const [sizeId, setSizeId] = useState(labelSizes[0]!.id)
  const [skip, setSkip] = useState(0)
  const [showPrice, setShowPrice] = useState(true)
  const [showBusiness, setShowBusiness] = useState(false)
  const size: LabelSize = labelSizes.find((candidate) => candidate.id === sizeId) ?? labelSizes[0]!

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    const rows = products.data ?? []
    if (!term) return rows
    return rows.filter((product) => [product.name, product.sku, product.barcode ?? '']
      .some((field) => field.toLowerCase().includes(term)))
  }, [products.data, search])
  const selections = useMemo(() => (products.data ?? [])
    .filter((product) => (quantities[product.sku] ?? 0) > 0)
    .map((product) => ({ item: product, quantity: quantities[product.sku]! })), [products.data, quantities])
  const labels = useMemo(() => expandLabels(selections), [selections])
  const pages = useMemo(() => paginateLabels(labels, size, skip), [labels, size, skip])
  const unprintable = selections.filter(({ item }) => !isEncodableBarcode(labelBarcodeValue(item)))

  const setQuantity = (sku: string, quantity: number) => setQuantities((current) => ({
    ...current, [sku]: Math.min(Math.max(Math.floor(quantity) || 0, 0), maxLabelsPerProduct),
  }))

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Tags size={14} /> Products · Pricing and Barcodes</p>
      <h1>Barcode label printing</h1></div>
      <button type="button" className="button button-primary" disabled={!labels.length || isAndroidApp}
        onClick={() => void printDocument()}>
        <Printer size={16} />Print {labels.length || ''} label{labels.length === 1 ? '' : 's'}
      </button>
    </div>
    {isAndroidApp && <p className="notice notice-error" role="status">Label printing needs the web or Windows app; this Android app prints receipts only.</p>}
    <article className="card appearance-card">
      <div className="flex flex-wrap items-end gap-3">
        <label className="search-control"><Search size={15} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name, SKU or barcode" aria-label="Search products" />
        </label>
        <Field label="Label size"><select value={sizeId} onChange={(event) => { setSizeId(event.target.value); setSkip(0) }}>
          {labelSizes.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
        </select></Field>
        {!size.thermal && <Field label="Skip used positions"><input type="number" min={0} max={labelsPerPage(size) - 1}
          value={skip} onChange={(event) => setSkip(Number(event.target.value))} /></Field>}
        <label className="label-toggle"><input type="checkbox" checked={showPrice} onChange={(event) => setShowPrice(event.target.checked)} /> Show price</label>
        <label className="label-toggle"><input type="checkbox" checked={showBusiness} onChange={(event) => setShowBusiness(event.target.checked)} /> Show business name</label>
        <button type="button" className="button" disabled={!filtered.length}
          onClick={() => setQuantities((current) => ({ ...current, ...Object.fromEntries(filtered.map((product) => [product.sku, current[product.sku] || 1])) }))}>
          Select shown
        </button>
        <button type="button" className="button" disabled={!selections.length} onClick={() => setQuantities({})}>Clear</button>
      </div>
      <p role="status">{selections.length} products selected · {labels.length} labels · {pages.length} page{pages.length === 1 ? '' : 's'}
        {labels.length >= maxLabelsPerPrint ? ` · capped at ${maxLabelsPerPrint} labels per print` : ''}</p>
      {!!unprintable.length && <p className="notice notice-error" role="alert">
        {unprintable.length} selected product{unprintable.length === 1 ? '' : 's'} ha{unprintable.length === 1 ? 's' : 've'} a barcode/SKU
        with characters Code 128 cannot print; those labels print without bars. Fix the SKU or barcode to make them scannable.</p>}
    </article>
    {products.isPending ? <Skeleton className="h-64" /> : products.isError ? <ErrorNotice error={products.error} retry={() => void products.refetch()} />
      : !filtered.length ? <Empty title="No products found" description="Active products matching the search will appear here." />
      : <article className="card"><div className="table-scroll"><table className="data-table">
        <thead><tr><th>Print</th><th>Product</th><th>SKU</th><th>Barcode</th><th>Price</th><th>Labels</th></tr></thead>
        <tbody>{filtered.slice(0, 500).map((product) => {
          const quantity = quantities[product.sku] ?? 0
          return <tr key={product.sku}>
            <td><input type="checkbox" checked={quantity > 0} aria-label={`Print labels for ${product.name}`}
              onChange={(event) => setQuantity(product.sku, event.target.checked ? 1 : 0)} /></td>
            <td>{product.name}</td><td>{product.sku}</td><td>{product.barcode ?? '—'}</td>
            <td>{money(product.price, business.currency)}</td>
            <td><input className="label-quantity" type="number" min={0} max={maxLabelsPerProduct} value={quantity}
              aria-label={`Labels for ${product.name}`} onChange={(event) => setQuantity(product.sku, Number(event.target.value))} /></td>
          </tr>
        })}</tbody>
      </table></div>
      {filtered.length > 500 && <p className="panel-notice">Showing the first 500 matches; search to narrow the list. “Select shown” still selects every match.</p>}
      </article>}
    {!!labels.length && <article className="card appearance-card">
      <h2>Preview</h2>
      <div className="label-preview" style={{ gridTemplateColumns: `repeat(${size.columns}, minmax(0, 1fr))` }}>
        {labels.slice(0, labelsPerPage(size)).map((product, index) => <Label key={index} product={product}
          businessName={business.name} currency={business.currency} showPrice={showPrice} showBusiness={showBusiness} />)}
      </div>
      {labels.length > labelsPerPage(size) && <p>Preview shows the first page; printing includes all {pages.length} pages.</p>}
    </article>}
    {createPortal(<div className="label-print-area" aria-hidden="true">
      <style>{`@page { size: ${size.pageWidth}mm ${size.pageHeight}mm; margin: 0; }`}</style>
      {pages.map((page, pageIndex) => <div key={pageIndex} className="label-print-page"
        style={{ width: `${size.pageWidth}mm`, height: `${size.pageHeight}mm`, paddingTop: `${size.marginTop}mm`, paddingLeft: `${size.marginLeft}mm` }}>
        <div className="label-print-grid" style={{ gridTemplateColumns: `repeat(${size.columns}, ${size.width}mm)`, gridAutoRows: `${size.height}mm` }}>
          {page.map((product, index) => product
            ? <Label key={index} product={product} businessName={business.name} currency={business.currency} showPrice={showPrice} showBusiness={showBusiness} />
            : <div key={index} />)}
        </div>
      </div>)}
    </div>, document.body)}
  </section>
}

function PriceList({ token, scope: { business } }: { token: string; scope: WorkspaceScope }) {
  const products = useLabelProducts(token, business.id)
  const [search, setSearch] = useState('')
  const [showBarcode, setShowBarcode] = useState(true)
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    const rows = products.data ?? []
    if (!term) return rows
    return rows.filter((product) => [product.name, product.sku, product.barcode ?? '']
      .some((field) => field.toLowerCase().includes(term)))
  }, [products.data, search])
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Tags size={14} /> Products · Pricing and Barcodes</p>
      <h1>Price list</h1></div>
      <button type="button" className="button button-primary" disabled={!filtered.length || isAndroidApp}
        onClick={() => void printDocument()}><Printer size={16} />Print price list</button>
    </div>
    {isAndroidApp && <p className="notice notice-error" role="status">Price list printing needs the web or Windows app; this Android app prints receipts only.</p>}
    <article className="card appearance-card">
      <div className="flex flex-wrap items-end gap-3">
        <label className="search-control"><Search size={15} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name, SKU or barcode" aria-label="Search products" />
        </label>
        <label className="label-toggle"><input type="checkbox" checked={showBarcode} onChange={(event) => setShowBarcode(event.target.checked)} /> Show barcode</label>
      </div>
      <p role="status">{filtered.length} active products</p>
    </article>
    {products.isPending ? <Skeleton className="h-64" /> : products.isError ? <ErrorNotice error={products.error} retry={() => void products.refetch()} />
      : !filtered.length ? <Empty title="No products found" description="Active products matching the search will appear here." />
      : <article className="card"><div className="table-scroll"><table className="data-table">
        <thead><tr><th>Product</th><th>SKU</th>{showBarcode && <th>Barcode</th>}<th>Price</th></tr></thead>
        <tbody>{filtered.map((product) => <tr key={product.sku}>
          <td>{product.name}</td><td>{product.sku}</td>{showBarcode && <td>{product.barcode ?? '—'}</td>}
          <td>{money(product.price, business.currency)}</td>
        </tr>)}</tbody>
      </table></div></article>}
    {createPortal(<div className="label-print-area price-list-print" aria-hidden="true">
      <style>{'@page { size: A4; margin: 12mm; }'}</style>
      <h1>{business.name} — Price list</h1>
      <p>{localDay(business.timeZone)} · {filtered.length} products · Prices in {business.currency}</p>
      <table>
        <thead><tr><th>Product</th><th>SKU</th>{showBarcode && <th>Barcode</th>}<th>Price</th></tr></thead>
        <tbody>{filtered.map((product) => <tr key={product.sku}>
          <td>{product.name}</td><td>{product.sku}</td>{showBarcode && <td>{product.barcode ?? '—'}</td>}
          <td>{money(product.price, business.currency)}</td>
        </tr>)}</tbody>
      </table>
    </div>, document.body)}
  </section>
}

export default function BarcodeLabels({ token, scope, view }: { token: string; scope: WorkspaceScope; view: LabelView }) {
  return view === 'price-list'
    ? <PriceList token={token} scope={scope} />
    : <BarcodeLabelPrinting token={token} scope={scope} />
}
