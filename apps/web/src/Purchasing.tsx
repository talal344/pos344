import { useEffect, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Plus, Truck } from 'lucide-react'
import { businessDate, endpoint, money, quantity, request, type Page, type Product } from './api'
import {
  decimalCost, decimalQuantity, DocumentModal, emptyTrace, ProductPicker, SearchBox, TablePage, TraceFields,
  traceInput, useCommandId, useRefreshInventory, WarehouseOptions,
  type DocumentDetail, type InventoryProps, type TraceFieldsValue,
} from './InventoryCommon'
import { ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Supplier = {
  id: string; name: string; phone: string | null; email: string | null; address: string | null
  taxNumber: string | null; status: 'active' | 'archived'; version: number
}
type OrderSummary = {
  id: string; number: string; supplierName: string; warehouseName: string; warehouseId: string
  createdAt: string; note: string; status: 'open' | 'partially_received' | 'received' | 'cancelled'
}
type OrderDetail = OrderSummary & {
  items: Array<{ productId: string; productName: string; quantity: string; received: string; remaining: string; unitCost: string }>
  receipts: Array<{ id: string; number: string; createdAt: string }>
}

export function Suppliers({ token, business, onDirty, startNew = false }: InventoryProps & { startNew?: boolean }) {
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('active')
  const [editor, setEditor] = useState<Supplier | 'new' | null>(startNew ? 'new' : null)
  const refresh = useRefreshInventory(business.id)
  const canWrite = business.permissions.includes('purchases.write')
  const suppliers = useQuery({
    queryKey: ['phase3', business.id, 'suppliers', page, search, status],
    queryFn: ({ signal }) => request<Page<Supplier>>(token, endpoint(business.id, 'purchases/suppliers', { page, q: search, status }), { signal }),
  })
  useEffect(() => { onDirty(editor !== null) }, [editor, onDirty])
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Truck size={14} /> Purchases</p><h1>Suppliers</h1></div>
      {canWrite && <button className="button button-primary" type="button" onClick={() => setEditor('new')}><Plus size={16} /> Add supplier</button>}</div>
    <article className="card">
      <div className="table-toolbar"><SearchBox label="Search suppliers" value={search} onChange={(text) => { setSearch(text); setPage(1) }} />
        <select aria-label="Supplier status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
          <option value="active">Active suppliers</option><option value="archived">Archived suppliers</option><option value="all">All suppliers</option>
        </select></div>
      <TablePage data={suppliers.data} loading={suppliers.isPending} error={suppliers.error} retry={() => void suppliers.refetch()}
        page={page} setPage={setPage} headers={['Supplier', 'Phone', 'Email', 'Tax number', 'Status']}
        render={suppliers.data?.items.map((supplier) => <tr key={supplier.id}>
          <td>{canWrite ? <button className="text-button" type="button" onClick={() => setEditor(supplier)}>{supplier.name}</button> : supplier.name}</td>
          <td>{supplier.phone ?? '—'}</td><td>{supplier.email ?? '—'}</td><td>{supplier.taxNumber ?? '—'}</td><td><Status value={supplier.status} /></td>
        </tr>)} />
    </article>
    {editor && <SupplierForm token={token} businessId={business.id} supplier={editor === 'new' ? undefined : editor}
      close={() => setEditor(null)} saved={() => { setEditor(null); void refresh() }} />}
  </section>
}

function SupplierForm({ token, businessId, supplier, close, saved }: {
  token: string; businessId: string; supplier?: Supplier; close: () => void; saved: () => void
}) {
  const [error, setError] = useState<unknown>(null)
  const [pending, setPending] = useState(false)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const form = new FormData(event.currentTarget)
    const optional = (key: string) => String(form.get(key) ?? '').trim() || null
    const body = {
      name: String(form.get('name') ?? '').trim(), phone: optional('phone'), email: optional('email'),
      address: optional('address'), taxNumber: optional('taxNumber'),
      ...(supplier && { version: supplier.version, status: form.get('status') }),
    }
    setPending(true)
    setError(null)
    try {
      await request<Supplier>(token, endpoint(businessId, supplier ? `purchases/suppliers/${supplier.id}` : 'purchases/suppliers'), {
        method: supplier ? 'PUT' : 'POST', body: JSON.stringify(body),
      })
      saved()
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  return <Modal title={supplier ? 'Edit supplier' : 'Add supplier'} description="Supplier contact and purchasing details." onClose={() => { if (!pending) close() }}>
    <form onSubmit={(event) => void save(event)}>
      <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
        <fieldset className="form-grid" disabled={pending}>
          <Field label="Supplier name" wide><input name="name" defaultValue={supplier?.name} maxLength={120} required /></Field>
          <Field label="Phone"><input name="phone" type="tel" defaultValue={supplier?.phone ?? ''} maxLength={40} /></Field>
          <Field label="Email"><input name="email" type="email" defaultValue={supplier?.email ?? ''} maxLength={254} /></Field>
          <Field label="Tax number"><input name="taxNumber" defaultValue={supplier?.taxNumber ?? ''} maxLength={120} /></Field>
          {supplier && <Field label="Status"><select name="status" defaultValue={supplier.status}><option value="active">Active</option><option value="archived">Archived</option></select></Field>}
          <Field label="Address" wide><textarea name="address" defaultValue={supplier?.address ?? ''} maxLength={500} /></Field>
        </fieldset>
      </div>
      <div className="modal-actions"><button className="button" type="button" disabled={pending} onClick={close}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save supplier'}</button></div>
    </form>
  </Modal>
}

export function PurchaseOrders(props: InventoryProps & { startNew?: boolean }) {
  const { token, business, onDirty } = props
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(props.startNew ?? false)
  const [orderId, setOrderId] = useState<string | null>(null)
  const [receiptId, setReceiptId] = useState<string | null>(null)
  const canWrite = business.permissions.includes('purchases.write')
  const canReceive = canWrite && business.permissions.includes('inventory.write')
  const orders = useQuery({
    queryKey: ['phase3', business.id, 'orders', page, search],
    queryFn: ({ signal }) => request<Page<OrderSummary>>(token, endpoint(business.id, 'purchases/orders', { page, q: search }), { signal }),
  })
  useEffect(() => { if (creating) onDirty(true) }, [creating, onDirty])
  function closeOrderForm() { setCreating(false); onDirty(false) }
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ClipboardList size={14} /> Purchases</p><h1>Purchase orders</h1></div>
      {canWrite && <button className="button button-primary" type="button" onClick={() => setCreating(true)}><Plus size={16} /> New purchase order</button>}</div>
    <article className="card">
      <div className="table-toolbar"><SearchBox label="Search purchase orders" value={search} onChange={(text) => { setSearch(text); setPage(1) }} /></div>
      <TablePage data={orders.data} loading={orders.isPending} error={orders.error} retry={() => void orders.refetch()}
        page={page} setPage={setPage} headers={['Order', 'Supplier', 'Warehouse', 'Status', 'Date']}
        render={orders.data?.items.map((order) => <tr key={order.id}>
          <td><button type="button" className="text-button" onClick={() => setOrderId(order.id)}>{order.number}</button></td>
          <td>{order.supplierName}</td><td>{order.warehouseName}</td><td><Status value={order.status} /></td>
          <td>{businessDate(order.createdAt, business.timeZone)}</td>
        </tr>)} />
    </article>
    {creating && <OrderForm {...props} close={closeOrderForm} saved={(order) => { closeOrderForm(); setOrderId(order.id); setPage(1) }} />}
    {orderId && !receiptId && <OrderModal {...props} orderId={orderId} canWrite={canWrite} canReceive={canReceive}
      close={() => setOrderId(null)} openReceipt={setReceiptId} />}
    {receiptId && <DocumentModal token={token} business={business} id={receiptId} close={() => setReceiptId(null)} />}
  </section>
}

type DraftOrderLine = { product: Product; quantity: string; unitCost: string }
function OrderForm({ token, business, warehouse, close, saved }: InventoryProps & { close: () => void; saved: (order: OrderDetail) => void }) {
  const [supplier, setSupplier] = useState('')
  const [supplierSearch, setSupplierSearch] = useState('')
  const [warehouseId, setWarehouseId] = useState(warehouse.id)
  const [lines, setLines] = useState<DraftOrderLine[]>([])
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const commandId = useCommandId()
  const refresh = useRefreshInventory(business.id)
  const suppliers = useQuery({
    queryKey: ['phase3', business.id, 'supplier-options', supplierSearch],
    queryFn: ({ signal }) => request<Page<Supplier>>(token, endpoint(business.id, 'purchases/suppliers', { q: supplierSearch, limit: 50 }), { signal }),
  })
  function changeLine(id: string, data: Partial<Omit<DraftOrderLine, 'product'>>) {
    setLines((rows) => rows.map((line) => line.product.id === id ? { ...line, ...data } : line))
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !supplier || !lines.length) return
    const body = { supplierId: supplier, warehouseId, note, items: lines.map(({ product, quantity, unitCost }) => ({ productId: product.id, quantity, unitCost })) }
    setPending(true)
    setError(null)
    try {
      const order = await request<OrderDetail>(token, endpoint(business.id, 'purchases/orders'), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      })
      await refresh()
      saved(order)
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }
  return <Modal title="New purchase order" description="Choose an active supplier and products to order." className="phase3-dialog" onClose={() => { if (!pending) close() }}>
    <form onSubmit={(event) => void save(event)}>
      <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
        <fieldset disabled={pending} className="phase3-form">
          <SearchBox label="Find suppliers for this order" value={supplierSearch} onChange={(text) => { setSupplierSearch(text); setSupplier('') }} />
          {suppliers.isError && <ErrorNotice error={suppliers.error} retry={() => void suppliers.refetch()} />}
          <div className="form-grid">
            <Field label="Supplier"><select required value={supplier} onChange={(event) => setSupplier(event.target.value)}>
              <option value="">{suppliers.isPending ? 'Loading suppliers…' : 'Select supplier'}</option>
              {suppliers.data?.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></Field>
            <Field label="Receiving warehouse"><select value={warehouseId} onChange={(event) => setWarehouseId(event.target.value)}>
              <WarehouseOptions business={business} />
            </select></Field>
          </div>
          <ProductPicker token={token} businessId={business.id} warehouseId={warehouseId} selected={lines.map(({ product }) => product.id)}
            add={(product) => setLines((items) => [...items, { product, quantity: '1', unitCost: product.cost ?? '0.00' }])} />
          {lines.map((line) => <div key={line.product.id} className="phase3-line">
            <div className="phase3-line-heading"><strong>{line.product.name}</strong>
              <button type="button" className="button button-sm" aria-label={`Remove ${line.product.name}`} onClick={() => setLines((items) => items.filter(({ product }) => product.id !== line.product.id))}>Remove</button>
            </div>
            <div className="form-grid">
              <Field label={`Order quantity for ${line.product.name}`}><input required inputMode="decimal" pattern={decimalQuantity}
                value={line.quantity} onChange={(event) => changeLine(line.product.id, { quantity: event.target.value })} /></Field>
              <Field label={`Unit cost for ${line.product.name}`}><input required inputMode="decimal" pattern={decimalCost}
                value={line.unitCost} onChange={(event) => changeLine(line.product.id, { unitCost: event.target.value })} /></Field>
            </div>
          </div>)}
          <Field label="Order note"><textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} /></Field>
        </fieldset>
      </div>
      <div className="modal-actions"><button type="button" className="button" disabled={pending} onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={pending || !supplier || !lines.length}>{pending ? 'Saving…' : 'Create purchase order'}</button></div>
    </form>
  </Modal>
}

function OrderModal({ token, business, orderId, canWrite, canReceive, onDirty, close, openReceipt }: InventoryProps & {
  orderId: string; canWrite: boolean; canReceive: boolean; close: () => void; openReceipt: (id: string) => void
}) {
  const [receiving, setReceiving] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const refresh = useRefreshInventory(business.id)
  const query = useQuery({
    queryKey: ['phase3', business.id, 'order', orderId],
    queryFn: ({ signal }) => request<OrderDetail>(token, endpoint(business.id, `purchases/orders/${orderId}`), { signal }),
  })
  const order = query.data
  const active = order?.status === 'open' || order?.status === 'partially_received'
  useEffect(() => { onDirty(receiving) }, [onDirty, receiving])
  async function cancelOrder() {
    if (cancelling) return
    setCancelling(true)
    setError(null)
    try {
      await request<OrderDetail>(token, endpoint(business.id, `purchases/orders/${orderId}/cancel`), { method: 'POST' })
      await refresh()
      setConfirmCancel(false)
    } catch (caught) {
      setError(caught)
    } finally {
      setCancelling(false)
    }
  }
  if (receiving && order) return <GoodsReceiveForm token={token} businessId={business.id} order={order}
    close={() => setReceiving(false)} saved={(document) => { setReceiving(false); openReceipt(document.id) }} />
  return <Modal title="Purchase order" description={order?.number ?? 'Loading order'} className="phase3-dialog" onClose={() => { if (!cancelling) close() }}>
    {query.isPending && <Skeleton className="table-skeleton" />}
    {query.isError && <div className="panel-notice"><ErrorNotice error={query.error} retry={() => void query.refetch()} /></div>}
    {order && <>
      <div className="panel-notice">
        <strong>{order.supplierName} · {order.warehouseName}</strong>
        <Status value={order.status} />{order.note && <p>{order.note}</p>}
        {error ? <ErrorNotice error={error} /> : null}
        {confirmCancel && <p role="status">Cancel the remaining order quantity? Posted goods received notes stay in the ledger.</p>}
      </div>
      <div className="table-scroll"><table className="data-table"><thead><tr>
        <th>Product</th><th>Ordered</th><th>Received</th><th>Remaining</th><th>Unit cost</th>
      </tr></thead><tbody>{order.items.map((line) => <tr key={line.productId}>
        <td>{line.productName}</td><td>{quantity(line.quantity)}</td><td>{quantity(line.received)}</td>
        <td>{quantity(line.remaining)}</td><td>{money(line.unitCost, business.currency)}</td>
      </tr>)}</tbody></table></div>
      {order.receipts.length > 0 && <div className="panel-notice"><strong>Goods received notes</strong>
        {order.receipts.map((receipt) => <button className="text-button" type="button" key={receipt.id}
          onClick={() => openReceipt(receipt.id)}>{receipt.number} · {businessDate(receipt.createdAt, business.timeZone)}</button>)}</div>}
    </>}
    <div className="modal-actions">
      <button className="button" type="button" disabled={cancelling} onClick={() => confirmCancel ? setConfirmCancel(false) : close()}>{confirmCancel ? 'Keep order' : 'Close'}</button>
      {active && canWrite && <button type="button" className="button" disabled={cancelling}
        onClick={() => confirmCancel ? void cancelOrder() : setConfirmCancel(true)}>{confirmCancel ? 'Confirm cancellation' : 'Cancel remaining order'}</button>}
      {active && canReceive && !confirmCancel && <button type="button" className="button button-primary" onClick={() => setReceiving(true)}>Receive goods</button>}
    </div>
  </Modal>
}

type DraftReceipt = { quantity: string; trace: TraceFieldsValue }
function GoodsReceiveForm({ token, businessId, order, close, saved }: {
  token: string; businessId: string; order: OrderDetail; close: () => void; saved: (document: DocumentDetail) => void
}) {
  const [lines, setLines] = useState<Record<string, DraftReceipt>>({})
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const commandId = useCommandId()
  const refresh = useRefreshInventory(businessId)
  const openLines = order.items.filter((item) => Number(item.remaining) > 0)
  const items = openLines.flatMap(({ productId }) => {
    const line = lines[productId]
    return line?.quantity ? [{ productId, quantity: line.quantity, ...traceInput(line.trace) }] : []
  })
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || !items.length) return
    setPending(true)
    setError(null)
    const body = { items, note }
    try {
      const receipt = await request<DocumentDetail>(token, endpoint(businessId, `purchases/orders/${order.id}/receipts`), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      })
      await refresh()
      saved(receipt)
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }
  return <Modal title="Receive goods" description={`${order.number} · ${order.warehouseName}`} className="phase3-dialog" onClose={() => { if (!pending) close() }}>
    <form onSubmit={(event) => void save(event)}>
      <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
        <fieldset className="phase3-form" disabled={pending}>
          {openLines.map((item) => {
            const line = lines[item.productId] ?? { quantity: '', trace: emptyTrace }
            const update = (next: DraftReceipt) => setLines((current) => ({ ...current, [item.productId]: next }))
            return <div className="phase3-line" key={item.productId}>
              <strong>{item.productName}</strong>
              <Field label={`Receive quantity for ${item.productName}`}><input inputMode="decimal" pattern={decimalQuantity} value={line.quantity}
                placeholder={`${quantity(item.remaining)} remaining`} onChange={(event) => update({ ...line, quantity: event.target.value })} /></Field>
              <TraceFields value={line.trace} change={(trace) => update({ ...line, trace })} />
            </div>
          })}
          <Field label="Delivery reference or note"><input maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} /></Field>
        </fieldset>
      </div>
      <div className="modal-actions"><button className="button" type="button" disabled={pending} onClick={close}>Back</button>
        <button className="button button-primary" type="submit" disabled={pending || !items.length}>{pending ? 'Posting…' : 'Post goods received note'}</button></div>
    </form>
  </Modal>
}
