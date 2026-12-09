import { useRef, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react'
import { businessDate, endpoint, money, quantity, request, type Business, type Page, type Product, type Warehouse } from './api'
import { Empty, ErrorNotice, Field, Modal, PrintButton, Skeleton, Status } from './ui'

export type InventoryProps = { token: string; business: Business; warehouse: Warehouse; onDirty: (dirty: boolean) => void }
export type DocumentKind = 'transfer' | 'adjustment' | 'count' | 'purchase'
export const documentTitles: Record<DocumentKind, string> = {
  transfer: 'Stock transfers', adjustment: 'Stock adjustments', count: 'Stock counts', purchase: 'Goods received notes',
}
export type DocumentSummary = {
  id: string; number: string; kind: DocumentKind; warehouseId: string; warehouseName: string
  destinationName: string | null; orderId: string | null; note: string; createdAt: string
}
export type DocumentDetail = DocumentSummary & {
  items: Array<{
    productId: string; productName: string; quantityDelta: string; value: string | null; unitCost: string | null
    countedQuantity: string | null; expectedQuantity: string | null
  }>
  tracking: Array<{ productId: string; kind: 'batch' | 'serial'; code: string; quantity: string; movementType: string; expiresOn: string | null; batch: string | null }>
}
export type TraceRow = { id: string; productId: string; productName: string; sku: string; code: string; kind: 'batch' | 'serial'
  batch: string | null; expiresOn: string | null; expired: boolean; quantity: string }

export const decimalQuantity = '[0-9]{1,9}(\\.[0-9]{1,3})?'
export const decimalCost = '[0-9]{1,12}(\\.[0-9]{1,2})?'
export const countQuantity = '[0-9]{1,15}(\\.[0-9]{1,3})?'

export function quantityInMillis(value: string) {
  if (!/^\d{1,15}(\.\d{1,3})?$/.test(value)) return 0n
  const [whole = '0', fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(3, '0'))
}

export function useCommandId() {
  const last = useRef({ key: '', id: '' })
  return (body: object) => {
    const key = JSON.stringify(body)
    if (last.current.key !== key) last.current = { key, id: crypto.randomUUID() }
    return last.current.id
  }
}

export function useRefreshInventory(businessId: string) {
  const client = useQueryClient()
  return async () => {
    await Promise.all(['phase3', 'dashboard', 'products', 'sale-products', 'stock-workspace', 'accounting', 'payables'].map((name) =>
      client.invalidateQueries({ queryKey: [name, businessId] })))
  }
}

export function SearchBox({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label className="search-control"><Search size={16} />
    <input type="search" aria-label={label} placeholder={label} maxLength={120} value={value} onChange={(event) => onChange(event.target.value)} />
  </label>
}

export function TablePage({ data, loading, error, retry, page, setPage, headers, render }: {
  data?: Page<unknown>; loading: boolean; error: unknown; retry: () => void
  page: number; setPage: (value: number) => void; headers: string[]; render: ReactNode
}) {
  if (loading) return <Skeleton className="table-skeleton" />
  if (error) return <div className="panel-notice"><ErrorNotice error={error} retry={retry} /></div>
  if (!data) return null
  const pages = Math.max(1, Math.ceil(data.total / data.limit))
  return <>
    {!data.items.length ? <Empty title="No records found" /> :
      <div className="table-scroll"><table className="data-table">
        <thead><tr>{headers.map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
        <tbody>{render}</tbody>
      </table></div>}
    <div className="table-footer"><span>{data.total} records</span><div>
      <button className="icon-button" type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
      <span>Page {page} of {pages}</span>
      <button className="icon-button" type="button" aria-label="Next page" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button>
    </div></div>
  </>
}

export function ProductPicker({ token, businessId, warehouseId, selected, add }: {
  token: string; businessId: string; warehouseId: string; selected: string[]; add: (product: Product) => void
}) {
  const [search, setSearch] = useState('')
  const products = useQuery({
    queryKey: ['phase3', businessId, 'picker-products', warehouseId, search.trim()],
    queryFn: ({ signal }) => request<Page<Product>>(token, endpoint(businessId, 'products', { warehouseId, q: search.trim(), limit: 8 }), { signal }),
  })
  return <div className="phase3-picker">
    <SearchBox label="Find products" value={search} onChange={setSearch} />
    {products.isPending && <Skeleton className="table-skeleton" />}
    {products.isError && <ErrorNotice error={products.error} retry={() => void products.refetch()} />}
    {products.data?.items.length === 0 && <Empty title="No products match this search" />}
    {products.data?.items.map((product) => <button type="button" className="result-button" key={product.id} disabled={selected.includes(product.id) || selected.length >= 50}
      onClick={() => { add(product); setSearch('') }}><Plus size={15} /><span>{product.name}<small>{product.sku} · {quantity(product.stock ?? '0')} in stock</small></span></button>)}
  </div>
}

export function WarehouseOptions({ business, except }: { business: Business; except?: string }) {
  return business.branches.map((branch) => {
    const choices = branch.warehouses.filter((warehouse) => warehouse.id !== except)
    return choices.length > 0 && <optgroup key={branch.id} label={branch.name}>
      {choices.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}
    </optgroup>
  })
}

export type TraceFieldsValue = { batch: string; expiresOn: string; serials: string }
export const emptyTrace: TraceFieldsValue = { batch: '', expiresOn: '', serials: '' }
export function traceInput(value: TraceFieldsValue) {
  const serials = value.serials.split(/[,\n]/).map((serial) => serial.trim()).filter(Boolean)
  return {
    ...(value.batch.trim() && { batch: value.batch.trim() }),
    ...(value.expiresOn && { expiresOn: value.expiresOn }),
    ...(serials.length && { serials }),
  }
}
export function TraceFields({ value, change }: { value: TraceFieldsValue; change: (field: TraceFieldsValue) => void }) {
  return <details className="phase3-trace-fields"><summary>Batch, expiry or serials</summary>
    <div className="form-grid">
      <Field label="Batch code"><input value={value.batch} maxLength={80} onChange={(event) => change({ ...value, batch: event.target.value })} /></Field>
      <Field label="Expiry date"><input type="date" value={value.expiresOn} onChange={(event) => change({ ...value, expiresOn: event.target.value })} /></Field>
      <Field label="Serial numbers" wide><textarea value={value.serials} placeholder="Separate serial numbers with commas or new lines" maxLength={8100}
        onChange={(event) => change({ ...value, serials: event.target.value })} /></Field>
    </div>
  </details>
}

export function DocumentModal({ token, business, id, close }: { token: string; business: Business; id: string; close: () => void }) {
  const query = useQuery({
    queryKey: ['phase3', business.id, 'document', id],
    queryFn: ({ signal }) => request<DocumentDetail>(token, endpoint(business.id, `inventory/documents/${id}`), { signal }),
  })
  const doc = query.data
  const title = doc?.kind === 'purchase' ? 'Goods received note' : doc?.kind === 'transfer' ? 'Stock transfer' :
    doc?.kind === 'adjustment' ? 'Stock adjustment' : doc?.kind === 'count' ? 'Stock count' : 'Inventory document'
  return <Modal title={title} description={doc?.number ?? 'Loading document'} className="receipt-dialog phase3-dialog" onClose={close}>
    <div className="receipt-body">
      {query.isPending && <Skeleton className="table-skeleton" />}
      {query.isError && <div className="panel-notice"><ErrorNotice error={query.error} retry={() => void query.refetch()} /></div>}
      {doc && <>
        <div className="panel-notice">
          <strong>{doc.warehouseName}{doc.destinationName && ` → ${doc.destinationName}`}</strong>
          <span>{businessDate(doc.createdAt, business.timeZone)}</span>
          {doc.note && <p>{doc.note}</p>}
        </div>
        <div className="table-scroll"><table className="data-table">
          <thead><tr><th>Product</th>{doc.kind === 'count' && <><th>Expected</th><th>Counted</th></>}<th>Quantity change</th><th>Unit cost</th><th>Value</th></tr></thead>
          <tbody>{doc.items.map((item) => <tr key={item.productId}>
            <td>{item.productName}</td>
            {doc.kind === 'count' && <><td>{item.expectedQuantity}</td><td>{item.countedQuantity}</td></>}
            <td>{quantity(item.quantityDelta)}</td>
            <td>{item.unitCost !== null ? money(item.unitCost, business.currency) : '—'}</td>
            <td>{item.value !== null ? money(item.value, business.currency) : '—'}</td>
          </tr>)}</tbody>
        </table></div>
        {doc.tracking.length > 0 && <div className="panel-notice">
          <strong>Traceable stock</strong>
          {doc.tracking.map((tag) => <div key={`${tag.productId}:${tag.movementType}:${tag.kind}:${tag.code}`}>
            <Status value={tag.kind} /> {tag.code}{tag.batch && ` · ${tag.batch}`} · {quantity(tag.quantity)}{tag.expiresOn && ` · Expires ${tag.expiresOn}`}
          </div>)}
        </div>}
      </>}
    </div>
    <div className="modal-actions"><button className="button" type="button" onClick={close}>Close</button>
      {doc && <PrintButton>Print document</PrintButton>}</div>
  </Modal>
}
