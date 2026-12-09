import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Boxes, Plus, Warehouse as WarehouseIcon } from 'lucide-react'
import { businessDate, endpoint, money, quantity, request, type Page, type Product } from './api'
import {
  countQuantity, decimalCost, decimalQuantity, DocumentModal, documentTitles, emptyTrace, ProductPicker, quantityInMillis, SearchBox, TablePage, TraceFields,
  traceInput, useCommandId, useRefreshInventory, WarehouseOptions,
  type DocumentDetail, type DocumentKind, type DocumentSummary, type InventoryProps, type TraceFieldsValue, type TraceRow,
} from './InventoryCommon'
import { ErrorNotice, Field, Modal, Status } from './ui'

type EditableKind = Exclude<DocumentKind, 'purchase'>
const titles: Record<EditableKind, string> = { transfer: 'New transfer', adjustment: 'New adjustment', count: 'New stock count' }

export function InventoryDocuments(props: InventoryProps & { kind: DocumentKind }) {
  const { token, business, warehouse, onDirty, kind } = props
  const [page, setPage] = useState(1)
  const [creating, setCreating] = useState(false)
  const [documentId, setDocumentId] = useState<string | null>(null)
  const canWrite = business.permissions.includes('inventory.write')
  const documents = useQuery({
    queryKey: ['phase3', business.id, 'documents', warehouse.id, kind, page],
    queryFn: ({ signal }) => request<Page<DocumentSummary>>(token, endpoint(business.id, 'inventory/documents', {
      page, kind, warehouseId: warehouse.id,
    }), { signal }),
  })
  useEffect(() => { onDirty(creating) }, [creating, onDirty])
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Boxes size={14} /> {kind === 'purchase' ? 'Purchases' : 'Inventory'}</p>
      <h1>{documentTitles[kind]}</h1><p className="page-subtitle">{warehouse.name}</p></div>
      {kind !== 'purchase' && canWrite && <button type="button" className="button button-primary" onClick={() => setCreating(true)}><Plus size={16} /> {titles[kind]}</button>}</div>
    <article className="card">
      <TablePage data={documents.data} loading={documents.isPending} error={documents.error} retry={() => void documents.refetch()}
        page={page} setPage={setPage} headers={['Document', 'Warehouse', ...(kind === 'transfer' ? ['Destination'] : []), 'Note', 'Date']}
        render={documents.data?.items.map((doc) => <tr key={doc.id}>
          <td><button type="button" className="text-button" onClick={() => setDocumentId(doc.id)}>{doc.number}</button></td>
          <td>{doc.warehouseName}</td>{kind === 'transfer' && <td>{doc.destinationName}</td>}
          <td>{doc.note || '—'}</td><td>{businessDate(doc.createdAt, business.timeZone)}</td>
        </tr>)} />
    </article>
    {creating && kind !== 'purchase' && <StockDocumentForm {...props} kind={kind} close={() => setCreating(false)} saved={(doc) => {
      setCreating(false); setDocumentId(doc.id); setPage(1)
    }} />}
    {documentId && <DocumentModal token={token} business={business} id={documentId} close={() => setDocumentId(null)} />}
  </section>
}

type StockDraft = { product: Product; quantity: string; direction: 'increase' | 'decrease'
  unitCost: string; tagId: string; counted: string; trace: TraceFieldsValue }

function StockDocumentForm({ token, business, warehouse, kind, close, saved }: InventoryProps & {
  kind: EditableKind; close: () => void; saved: (document: DocumentDetail) => void
}) {
  const [destinationId, setDestinationId] = useState('')
  const [note, setNote] = useState('')
  const [lines, setLines] = useState<StockDraft[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const commandId = useCommandId()
  const refresh = useRefreshInventory(business.id)
  const canCost = business.permissions.includes('products.cost')
  const destinations = business.branches.some((branch) => branch.warehouses.some((item) => item.id !== warehouse.id))
  function changeLine(id: string, line: StockDraft) {
    setLines((current) => current.map((item) => item.product.id === id ? line : item))
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !lines.length) return
    const items = lines.map((line) => {
      const productId = line.product.id
      const tag = line.tagId ? { tagId: line.tagId } : {}
      const unitCost = canCost && line.unitCost ? { unitCost: line.unitCost } : {}
      if (kind === 'transfer') return { productId, quantity: line.quantity, ...tag }
      if (kind === 'adjustment') return { productId, direction: line.direction, quantity: line.quantity,
        ...(line.direction === 'increase' ? { ...unitCost, ...traceInput(line.trace) } : tag) }
      const expectedQuantity = line.product.stock ?? '0'
      const difference = quantityInMillis(line.counted) - quantityInMillis(expectedQuantity)
      return { productId, expectedQuantity, countedQuantity: line.counted,
        ...(difference > 0n ? { ...unitCost, ...traceInput(line.trace) } : difference < 0n ? tag : {}) }
    })
    const body = { kind, warehouseId: warehouse.id, note, items, ...(kind === 'transfer' && { destinationId }) }
    setPending(true)
    setError(null)
    try {
      const document = await request<DocumentDetail>(token, endpoint(business.id, 'inventory/documents'), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      })
      await refresh()
      saved(document)
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }
  return <Modal title={titles[kind]} description={warehouse.name} className="phase3-dialog" onClose={() => { if (!pending) close() }}>
    <form onSubmit={(event) => void save(event)}>
      <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
        <fieldset className="phase3-form" disabled={pending}>
          {kind === 'transfer' && <Field label="Destination warehouse"><select required value={destinationId} onChange={(event) => setDestinationId(event.target.value)}>
            <option value="">{destinations ? 'Select destination' : 'Add another warehouse to transfer stock'}</option>
            <WarehouseOptions business={business} except={warehouse.id} />
          </select></Field>}
          <ProductPicker token={token} businessId={business.id} warehouseId={warehouse.id} selected={lines.map(({ product }) => product.id)}
            add={(product) => setLines((current) => [...current, { product, quantity: '1', direction: 'decrease', unitCost: '', tagId: '', counted: '', trace: emptyTrace }])} />
          {lines.map((line) => <StockLineForm key={line.product.id} token={token} businessId={business.id} warehouseId={warehouse.id}
            kind={kind} line={line} canCost={canCost} change={(next) => changeLine(line.product.id, next)}
            remove={() => setLines((current) => current.filter((item) => item.product.id !== line.product.id))} />)}
          <Field label="Reason"><textarea required maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
        </fieldset>
      </div>
      <div className="modal-actions"><button type="button" className="button" disabled={pending} onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={pending || !lines.length || (kind === 'transfer' && !destinationId)}>
          {pending ? 'Posting…' : `Post ${kind === 'count' ? 'stock count' : kind}`}
        </button></div>
    </form>
  </Modal>
}

function StockLineForm({ token, businessId, warehouseId, kind, line, canCost, change, remove }: {
  token: string; businessId: string; warehouseId: string; kind: EditableKind; line: StockDraft; canCost: boolean
  change: (line: StockDraft) => void; remove: () => void
}) {
  const countDifference = line.counted === '' ? 0n : quantityInMillis(line.counted) - quantityInMillis(line.product.stock ?? '0')
  const adding = kind === 'adjustment' ? line.direction === 'increase' : kind === 'count' && countDifference > 0n
  const removing = kind === 'transfer' || (kind === 'adjustment' && line.direction === 'decrease') ||
    (kind === 'count' && countDifference < 0n)
  const [traceSearch, setTraceSearch] = useState('')
  const tags = useQuery({
    enabled: removing,
    queryKey: ['phase3', businessId, 'trace-options', warehouseId, line.product.id, traceSearch],
    queryFn: ({ signal }) => request<Page<TraceRow>>(token, endpoint(businessId, 'inventory/trace', {
      warehouseId, productId: line.product.id, q: traceSearch, limit: 30,
    }), { signal }),
  })
  return <div className="phase3-line">
    <div className="phase3-line-heading"><div><strong>{line.product.name}</strong><p>Expected stock {quantity(line.product.stock ?? '0')}</p></div>
      <button type="button" className="button button-sm" aria-label={`Remove ${line.product.name}`} onClick={remove}>Remove</button>
    </div>
    <div className="form-grid">
      {kind === 'adjustment' && <Field label={`Direction for ${line.product.name}`}><select value={line.direction}
        onChange={(event) => change({ ...line, direction: event.target.value as StockDraft['direction'], tagId: '' })}>
        <option value="decrease">Decrease</option><option value="increase">Increase</option>
      </select></Field>}
      {kind === 'count' ? <Field label={`Counted quantity for ${line.product.name}`}><input required inputMode="decimal" pattern={countQuantity}
        value={line.counted} onChange={(event) => change({ ...line, counted: event.target.value, tagId: '' })} /></Field> :
        <Field label={`Quantity for ${line.product.name}`}><input required inputMode="decimal" pattern={decimalQuantity}
          value={line.quantity} onChange={(event) => change({ ...line, quantity: event.target.value })} /></Field>}
      {adding && canCost && <Field label={`Unit cost for ${line.product.name}`}>
        <input inputMode="decimal" pattern={decimalCost} placeholder="Use current cost" value={line.unitCost}
          onChange={(event) => change({ ...line, unitCost: event.target.value })} />
      </Field>}
    </div>
    {adding && <TraceFields value={line.trace} change={(trace) => change({ ...line, trace })} />}
    {removing && <>
      {tags.isError && <ErrorNotice error={tags.error} retry={() => void tags.refetch()} />}
      {!!tags.data?.items.length && <Field label={`Batch or serial for ${line.product.name}`}><select value={line.tagId}
        onChange={(event) => change({ ...line, tagId: event.target.value })}>
        <option value="">Allocate automatically</option>
        {tags.data.items.map((tag) => <option key={tag.id} value={tag.id}>{tag.code} · {quantity(tag.quantity)}{tag.expired ? ' · Expired' : ''}</option>)}
      </select></Field>}
      {((tags.data?.total ?? 0) > 30 || traceSearch) && <SearchBox label={`Find batch or serial for ${line.product.name}`} value={traceSearch}
        onChange={(text) => { setTraceSearch(text); change({ ...line, tagId: '' }) }} />}
    </>}
  </div>
}

type Movement = { id: string; productName: string; sku: string; quantity: string; value: string | null; movementType: string
  documentId: string | null; documentNumber: string | null; saleNumber: string | null; productionOrderId: string | null; createdAt: string }
type ValuationRow = { id: string; name: string; sku: string; quantity: string; value: string; ledgerQuantity: string; ledgerValue: string; averageCost: string }
type Valuation = Page<ValuationRow> & { reconciled: boolean; warehouseValue: string; warehouseLedger: string; businessValue: string; generalLedger: string }

export function StockMovements({ token, business, warehouse }: InventoryProps) {
  const [page, setPage] = useState(1)
  const [documentId, setDocumentId] = useState<string | null>(null)
  const query = useQuery({
    queryKey: ['phase3', business.id, 'movements', warehouse.id, page],
    queryFn: ({ signal }) => request<Page<Movement>>(token, endpoint(business.id, 'inventory/movements', { warehouseId: warehouse.id, page }), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Boxes size={14} /> Inventory</p><h1>Stock movements</h1><p className="page-subtitle">{warehouse.name}</p></div></div>
    <article className="card">
      <TablePage data={query.data} loading={query.isPending} error={query.error} retry={() => void query.refetch()} page={page} setPage={setPage}
        headers={['Product', 'Movement', 'Quantity', 'Value', 'Reference', 'Date']} render={query.data?.items.map((movement) => <tr key={movement.id}>
          <td>{movement.productName}<small className="receipt-sku">{movement.sku}</small></td><td><Status value={movement.movementType} /></td>
          <td>{quantity(movement.quantity)}</td><td>{movement.value !== null ? money(movement.value, business.currency) : '—'}</td>
          <td>{movement.documentId ? <button className="text-button" type="button" onClick={() => setDocumentId(movement.documentId)}>{movement.documentNumber}</button> :
            movement.saleNumber ?? (movement.productionOrderId ? 'Production order' : 'Opening stock')}</td>
          <td>{businessDate(movement.createdAt, business.timeZone)}</td>
        </tr>)} />
    </article>
    {documentId && <DocumentModal token={token} business={business} id={documentId} close={() => setDocumentId(null)} />}
  </section>
}

export function Traceability({ token, business, warehouse, view = 'stock-trace' }: InventoryProps & {
  view?: 'stock-trace' | 'stock-expiry' | 'stock-expired'
}) {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [expiry, setExpiry] = useState(view === 'stock-expired' ? 'expired' : view === 'stock-expiry' ? 'soon' : 'all')
  const [availability, setAvailability] = useState('in_stock')
  const [activeTag, setActiveTag] = useState<TraceRow | null>(null)
  const query = useQuery({
    queryKey: ['phase3', business.id, 'trace', warehouse.id, page, search, expiry, availability],
    queryFn: ({ signal }) => request<Page<TraceRow>>(token, endpoint(business.id, 'inventory/trace', {
      warehouseId: warehouse.id, page, q: search, expiry, availability,
    }), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Boxes size={14} /> Inventory</p><h1>{view === 'stock-expired' ? 'Expired stock' : view === 'stock-expiry' ? 'Expiry management' : 'Batches, expiry and serials'}</h1><p className="page-subtitle">{warehouse.name}</p></div></div>
    <article className="card">
      <div className="table-toolbar">
        <SearchBox label="Search batches and serials" value={search} onChange={(text) => { setSearch(text); setPage(1) }} />
        <select aria-label="Expiry filter" value={expiry} onChange={(event) => { setExpiry(event.target.value); setPage(1) }}>
          <option value="all">All expiry dates</option><option value="expired">Expired</option><option value="soon">Expires within 30 days</option>
        </select>
        <select aria-label="Stock availability" value={availability} onChange={(event) => { setAvailability(event.target.value); setPage(1) }}>
          <option value="in_stock">In stock</option><option value="all">Include depleted stock</option>
        </select>
      </div>
      <TablePage data={query.data} loading={query.isPending} error={query.error} retry={() => void query.refetch()} page={page} setPage={setPage}
        headers={['Product', 'Type', 'Batch or serial', 'Expiry', 'Quantity']} render={query.data?.items.map((tag) => <tr key={tag.id}>
          <td>{tag.productName}<small className="receipt-sku">{tag.sku}</small></td>
          <td><Status value={tag.kind} /></td><td><button type="button" className="text-button" onClick={() => setActiveTag(tag)}>{tag.code}</button>
            {tag.batch && <small className="receipt-sku">Batch {tag.batch}</small>}</td>
          <td>{tag.expiresOn ?? '—'}{tag.expired && <div><Status value="expired" /></div>}</td><td>{quantity(tag.quantity)}</td>
        </tr>)} />
    </article>
    {activeTag && <TraceHistory token={token} business={business} tag={activeTag} close={() => setActiveTag(null)} />}
  </section>
}

function TraceHistory({ token, business, tag, close }: Pick<InventoryProps, 'token' | 'business'> & { tag: TraceRow; close: () => void }) {
  const [page, setPage] = useState(1)
  const history = useQuery({
    queryKey: ['phase3', business.id, 'trace-history', tag.id, page],
    queryFn: ({ signal }) => request<Page<{
      id: string; quantity: string; movementType: string; warehouseName: string; reference: string | null; createdAt: string
    }>>(token, endpoint(business.id, `inventory/trace/${tag.id}/movements`, { page }), { signal }),
  })
  return <Modal title={`${tag.kind === 'serial' ? 'Serial' : 'Batch'} ${tag.code}`} description={tag.productName} className="phase3-dialog" onClose={close}>
    <TablePage data={history.data} loading={history.isPending} error={history.error} retry={() => void history.refetch()} page={page} setPage={setPage}
      headers={['Movement', 'Warehouse', 'Quantity', 'Reference', 'Date']} render={history.data?.items.map((movement) => <tr key={movement.id}>
        <td><Status value={movement.movementType} /></td><td>{movement.warehouseName}</td><td>{quantity(movement.quantity)}</td>
        <td>{movement.reference ?? '—'}</td><td>{businessDate(movement.createdAt, business.timeZone)}</td>
      </tr>)} />
    <div className="modal-actions"><button className="button" type="button" onClick={close}>Close</button></div>
  </Modal>
}

export function StockValuation({ token, business, warehouse }: InventoryProps) {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const query = useQuery({
    queryKey: ['phase3', business.id, 'valuation', warehouse.id, page, search],
    queryFn: ({ signal }) => request<Valuation>(token, endpoint(business.id, 'inventory/valuation', { warehouseId: warehouse.id, page, q: search }), { signal }),
  })
  const valuation = query.data
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Boxes size={14} /> Inventory</p><h1>Stock valuation</h1><p className="page-subtitle">{warehouse.name}</p></div>
      {valuation && <Status value={valuation.reconciled ? 'reconciled' : 'difference detected'} />}</div>
    <article className="card">
      {valuation && <div className="panel-notice">
        <p>Warehouse value <strong>{money(valuation.warehouseValue, business.currency)}</strong> · Movement ledger {money(valuation.warehouseLedger, business.currency)}</p>
        <p>Business inventory {money(valuation.businessValue, business.currency)} · General ledger {money(valuation.generalLedger, business.currency)}</p>
      </div>}
      <div className="table-toolbar"><SearchBox label="Search valued products" value={search} onChange={(text) => { setSearch(text); setPage(1) }} /></div>
      <TablePage data={valuation} loading={query.isPending} error={query.error} retry={() => void query.refetch()} page={page} setPage={setPage}
        headers={['Product', 'Quantity', 'Movement quantity', 'Average cost', 'Carrying value', 'Movement value']}
        render={valuation?.items.map((row) => <tr key={row.id}>
          <td>{row.name}<small className="receipt-sku">{row.sku}</small></td><td>{quantity(row.quantity)}</td><td>{quantity(row.ledgerQuantity)}</td>
          <td>{money(row.averageCost, business.currency)}</td><td>{money(row.value, business.currency)}</td><td>{money(row.ledgerValue, business.currency)}</td>
        </tr>)} />
    </article>
  </section>
}

export function WarehouseSetup({ token, business, userId, onDirty }: InventoryProps & { userId: string }) {
  const [adding, setAdding] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const client = useQueryClient()
  useEffect(() => { onDirty(adding) }, [adding, onDirty])
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = new FormData(event.currentTarget)
    setPending(true)
    setError(null)
    try {
      await request(token, endpoint(business.id, 'inventory/warehouses'), { method: 'POST', body: JSON.stringify({
        branchId: form.get('branchId'), name: form.get('name'), code: String(form.get('code')).trim().toUpperCase(),
      }) })
      await client.invalidateQueries({ queryKey: ['profile', userId] })
      setAdding(false)
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><WarehouseIcon size={14} /> Settings</p><h1>Warehouses</h1></div>
      <button className="button button-primary" type="button" onClick={() => { setAdding(true); setError(null) }}><Plus size={16} /> Add warehouse</button></div>
    <article className="card">
      <div className="table-scroll"><table className="data-table"><thead><tr><th>Warehouse</th><th>Code</th><th>Branch</th></tr></thead>
        <tbody>{business.branches.flatMap((branch) => branch.warehouses.map((warehouse) => <tr key={warehouse.id}>
          <td>{warehouse.name}</td><td>{warehouse.code}</td><td>{branch.name}</td>
        </tr>))}</tbody></table></div>
    </article>
    {adding && <Modal title="Add warehouse" description="Create an inventory location in an existing branch." onClose={() => { if (!pending) setAdding(false) }}>
      <form onSubmit={(event) => void save(event)}>
        <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
          <fieldset disabled={pending} className="form-grid">
            <Field label="Warehouse name"><input name="name" required maxLength={120} /></Field>
            <Field label="Warehouse code"><input name="code" required maxLength={16} pattern="[A-Za-z0-9][A-Za-z0-9\-]{0,15}" /></Field>
            <Field label="Branch" wide><select name="branchId" required>
              {business.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </select></Field>
          </fieldset>
        </div>
        <div className="modal-actions"><button className="button" type="button" disabled={pending} onClick={() => setAdding(false)}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save warehouse'}</button></div>
      </form>
    </Modal>}
  </section>
}
