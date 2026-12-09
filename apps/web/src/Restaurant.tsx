import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardList, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { endpoint, quantity, request, type WorkspaceScope } from './api'
import { decimalQuantity, ProductPicker, quantityInMillis } from './InventoryCommon'
import type { CheckoutProduct } from './offline'
import { KitchenDispatch } from './Kitchen'
import { SaleCheckout, SaleReceiptLookup } from './Sales'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Table = {
  id: string; name: string; area: string | null; column: number | null; row: number | null; version: number
  orderId: string | null; warehouseId: string | null; lastSaleId: string | null
}
type OrderLine = { product: CheckoutProduct & { status: 'active' | 'archived' }; quantity: string }
type Order = {
  id: string; tableName: string; status: 'open' | 'paid' | 'canceled'; version: number; saleId: string | null; items: OrderLine[]
  kitchenTicket: { id: string; status: string; version: number; stationName: string } | null
}
type Props = { token: string; scope: WorkspaceScope; online: boolean; onDirty: (dirty: boolean) => void }
const validQuantity = new RegExp(`^${decimalQuantity}$`)

function useOrder({ token, scope, online }: Pick<Props, 'token' | 'scope' | 'online'>, orderId?: string | null, checkout = false) {
  const { business, warehouse } = scope
  return useQuery({
    queryKey: ['restaurant-order', business.id, warehouse.id, orderId, checkout],
    queryFn: ({ signal }) => request<Order>(token,
      endpoint(business.id, `restaurant/orders/${orderId}`, { warehouseId: warehouse.id }), { signal }),
    enabled: online && !!orderId,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function RestaurantTables(props: Props & { checkout: (id: string, table: string) => void }) {
  const { token, scope, online, onDirty } = props
  const { business, branch, warehouse } = scope
  const [table, setTable] = useState<Table>()
  const [settings, setSettings] = useState<Table | 'new'>()
  const [floor, setFloor] = useState(false)
  const [receipt, setReceipt] = useState<string>()
  const query = useQueryClient()
  const tables = useQuery({
    queryKey: ['restaurant-tables', business.id, branch.id],
    queryFn: ({ signal }) => request<{ items: Table[] }>(token, endpoint(business.id, 'restaurant/tables', { branchId: branch.id }), { signal }),
    enabled: online,
  })
  const canSetup = business.permissions.includes('settings.manage')
  const canWrite = business.permissions.includes('sales.write')
  const canEdit = canWrite && business.permissions.includes('products.read')
  const canRead = canWrite || business.permissions.includes('sales.read')
  const canOpen = (row: Table) => row.orderId ? canRead && row.warehouseId === warehouse.id : canEdit
  const tableStatus = (row: Table) => !canRead ? 'Restricted' : row.orderId ? 'Open' : 'Available'
  function changed() {
    void query.invalidateQueries({ queryKey: ['restaurant-tables', business.id, branch.id] })
    void query.invalidateQueries({ queryKey: ['kitchen-board', business.id, branch.id] })
  }

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ClipboardList size={14} /> Sales <span>/</span> Transactions</p>
        <h1>Table orders</h1><p className="page-subtitle">{branch.name}<span className="light-dot" />{warehouse.name}</p></div>
      <div className="page-actions">
        <button type="button" className="button" disabled={!online || tables.isFetching} onClick={() => void tables.refetch()}>
          <RefreshCw size={15} />Refresh tables</button>
        <button type="button" className="button" onClick={() => setFloor(!floor)}>{floor ? 'Table list' : 'Floor plan'}</button>
        {canSetup && <button type="button" className="button button-primary" disabled={!online} onClick={() => setSettings('new')}><Plus size={16} />Add table</button>}
      </div>
    </div>
    {!online && <p role="status" className="notice notice-error">Reconnect to manage table orders.</p>}
    <article className="card">
      {online && tables.isPending && <Skeleton className="table-skeleton" />}
      {tables.isError && <div className="panel-notice"><ErrorNotice error={tables.error} retry={() => void tables.refetch()} /></div>}
      {tables.data?.items.length === 0 && <Empty title="No tables in this branch" />}
      {!!tables.data?.items.length && (floor ? <RestaurantFloorPlan tables={tables.data.items}
        canOpen={(row) => online && canOpen(row)} status={tableStatus} open={setTable} /> : <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Table</th><th scope="col">Area</th><th scope="col">Status</th><th scope="col">Order warehouse</th><th scope="col">Actions</th></tr></thead>
        <tbody>{tables.data.items.map((row) => {
          const orderWarehouse = branch.warehouses.find(({ id }) => id === row.warehouseId)
          return <tr key={row.id}>
            <td><strong>{row.name}</strong></td><td>{row.area ?? '—'}</td><td><Status value={tableStatus(row)} /></td>
            <td>{orderWarehouse?.name ?? '—'}</td><td><div className="page-actions">
              {canOpen(row) && <button className="button button-sm" type="button" disabled={!online}
                onClick={() => setTable(row)}>{row.orderId ? 'Open order' : 'Start order'}</button>}
              {canSetup && <button className="button button-sm" type="button" disabled={!online}
                onClick={() => setSettings(row)}>Edit table</button>}
              {canRead && row.orderId && row.warehouseId !== warehouse.id && <span>Switch to the order warehouse to open it.</span>}
              {row.lastSaleId && business.permissions.includes('sales.read') && <button className="text-button" type="button"
                disabled={!online} onClick={() => setReceipt(row.lastSaleId ?? undefined)}>Last receipt</button>}
            </div></td>
          </tr>
        })}</tbody>
      </table></div>)}
    </article>
    {settings && <TableSettings token={token} scope={scope} online={online} table={settings === 'new' ? undefined : settings}
      close={() => setSettings(undefined)} changed={changed} />}
    {table && <TableOrder {...props} table={table} canEdit={canEdit} canWrite={canWrite} changed={changed}
      destinations={(tables.data?.items ?? []).filter((candidate) => candidate.id !== table.id && !candidate.orderId)}
      close={() => { onDirty(false); setTable(undefined) }} />}
    {receipt && <SaleReceiptLookup token={token} scope={scope} saleId={receipt} onClose={() => setReceipt(undefined)} />}
  </section>
}

function RestaurantFloorPlan({ tables, canOpen, status, open }: {
  tables: Table[]; canOpen: (table: Table) => boolean; status: (table: Table) => string; open: (table: Table) => void
}) {
  const groups = new Map<string, { label: string; tables: Table[] }>()
  for (const table of tables) {
    const key = table.area?.toLowerCase() ?? ''
    const group = groups.get(key) ?? { label: table.area ?? 'Unassigned area', tables: [] }
    group.tables.push(table)
    groups.set(key, group)
  }
  function cell(table: Table, positioned = false) {
    const style = positioned ? { gridColumn: table.column ?? undefined, gridRow: table.row ?? undefined } : undefined
    return <button className="button flex-col items-start justify-center" type="button" key={table.id}
      style={style} onClick={() => open(table)} disabled={!canOpen(table)}><strong>{table.name}</strong><Status value={status(table)} /></button>
  }
  return <div className="panel-notice" role="region" aria-label="Restaurant floor plan">
    {[...groups.values()].map((group) => {
      const placed = group.tables.filter(({ column }) => column !== null)
      const unplaced = group.tables.filter(({ column }) => column === null)
      const columns = Math.max(1, ...placed.map(({ column }) => column ?? 1))
      return <section className="space-y-2" key={group.label}>
        <h2>{group.label}</h2>
        {placed.length > 0 && <div className="table-scroll"><div className="grid min-w-fit auto-rows-[4rem] gap-2"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(8rem, 1fr))` }}>
          {placed.map((table) => cell(table, true))}
        </div></div>}
        {unplaced.length > 0 && <div className="space-y-2"><p>Unplaced tables</p>
          <div className="flex flex-wrap gap-2">{unplaced.map((table) => cell(table))}</div></div>}
      </section>
    })}
  </div>
}

function TableSettings({ token, scope, online, table, close, changed }: Pick<Props, 'token' | 'scope' | 'online'> & {
  table?: Table; close: () => void; changed: () => void
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const text = (name: string) => String(form.get(name) ?? '').trim()
    const column = text('column')
    const row = text('row')
    setPending(true)
    setError(undefined)
    try {
      await request(token, endpoint(scope.business.id, table ? `restaurant/tables/${table.id}` : 'restaurant/tables'), {
        method: table ? 'PATCH' : 'POST', body: JSON.stringify({
          branchId: scope.branch.id, name: text('name'), area: text('area') || null,
          column: column ? Number(column) : null, row: row ? Number(row) : null, ...(table ? { version: table.version } : {}),
        }),
      })
      changed()
      close()
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }
  return <Modal title={table ? 'Edit table layout' : 'Add table'} description={scope.branch.name} onClose={() => { if (!pending) close() }}>
    <form onSubmit={(event) => void save(event)}>
      <div className="panel-notice">
        <Field label="Table name"><input name="name" defaultValue={table?.name} maxLength={120} required disabled={pending} /></Field>
        <Field label="Dining area"><input name="area" defaultValue={table?.area ?? ''} maxLength={80} disabled={pending} /></Field>
        <div className="form-grid">
          <Field label="Floor column"><input name="column" type="number" min={1} max={8} defaultValue={table?.column ?? ''} disabled={pending} /></Field>
          <Field label="Floor row"><input name="row" type="number" min={1} max={30} defaultValue={table?.row ?? ''} disabled={pending} /></Field>
        </div>
        {error ? <ErrorNotice error={error} /> : null}
      </div>
      <div className="modal-actions"><button className="button button-primary" type="submit" disabled={!online || pending}>Save table</button></div>
    </form>
  </Modal>
}

type OrderProps = Props & {
  table: Table; canWrite: boolean; canEdit: boolean; close: () => void; changed: () => void; checkout: (id: string, table: string) => void
  destinations: Table[]
}

function TableOrder(props: OrderProps) {
  const order = useOrder(props, props.table.orderId)
  const loading = !!props.table.orderId && (order.isPending || (order.isFetching && !order.isFetchedAfterMount))
  return <TableOrderForm {...props} order={order.data} loading={loading} error={order.error} retry={() => void order.refetch()}
    key={order.data ? `${order.data.id}:${order.data.version}` : 'new'} />
}

function TableOrderForm({ token, scope, online, onDirty, table, canWrite, canEdit, close, changed, checkout, destinations,
  order, loading, error, retry }: OrderProps & { order?: Order; loading: boolean; error: unknown; retry: () => void }) {
  const [lines, setLines] = useState<OrderLine[]>(() => order?.items ?? [])
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState<'discard' | 'cancel' | 'transfer'>()
  const [destination, setDestination] = useState('')
  const [saveError, setSaveError] = useState<unknown>()
  const savedQuantities = new Map(order?.items.map((line) => [line.product.id, line.quantity]))
  const dirty = lines.length !== savedQuantities.size || lines.some((line) => savedQuantities.get(line.product.id) !== line.quantity)
  useEffect(() => { onDirty(dirty || pending) }, [dirty, onDirty, pending])
  const isOpen = !loading && !error && (!order || order.status === 'open')
  const editable = canEdit && isOpen && !confirm
  const valid = lines.length > 0 && lines.every((line) =>
    line.product.status === 'active' && validQuantity.test(line.quantity) && quantityInMillis(line.quantity) > 0n)
  const orderRef = order && { id: order.id, version: order.version }

  async function update(action: 'hold' | 'cancel' | 'transfer' = 'hold') {
    setPending(true)
    setSaveError(undefined)
    try {
      const path = action === 'hold' ? 'restaurant/orders' : `restaurant/orders/${action}`
      await request(token, endpoint(scope.business.id, path), {
        method: 'POST',
        body: JSON.stringify(action === 'hold' ? {
          branchId: scope.branch.id, warehouseId: scope.warehouse.id, tableId: table.id, order: orderRef,
          items: lines.map(({ product, quantity }) => ({ productId: product.id, quantity })),
        } : action === 'transfer' ? { ...orderRef, tableId: destination } : orderRef),
      })
      changed()
      close()
    } catch (caught) {
      setSaveError(caught)
      changed()
    } finally {
      setPending(false)
    }
  }

  return <Modal title={table.name} description={`Held order · ${scope.warehouse.name}`} onClose={() => {
    if (!pending) {
      if (dirty) setConfirm('discard')
      else close()
    }
  }}>
    <div className="panel-notice">
      {loading && <Skeleton className="table-skeleton" />}
      {error ? <ErrorNotice error={error} retry={retry} /> : null}
      {saveError ? <ErrorNotice error={saveError} /> : null}
      {order && order.status !== 'open' && <p role="status">This order is {order.status}.</p>}
      {editable && online && <fieldset disabled={pending} className="phase3-form">
        <ProductPicker token={token} businessId={scope.business.id} warehouseId={scope.warehouse.id}
          selected={lines.map(({ product }) => product.id)} add={(product) => setLines((current) => [...current, { product, quantity: '1' }])} />
      </fieldset>}
      {lines.length > 0 && <ul className="cart-lines">{lines.map((line) => <li key={line.product.id}>
        <div><strong>{line.product.name}</strong><small>{line.product.sku}{line.product.status === 'archived' && ' · Archived'}</small></div>
        {editable ? <label className="cart-quantity"><span className="sr-only">Quantity for {line.product.name}</span>
          <input inputMode="decimal" maxLength={13} value={line.quantity} disabled={!online || pending} onChange={(event) =>
            setLines((current) => current.map((row) => row === line ? { ...row, quantity: event.target.value } : row))} />
        </label> : <span>{quantity(line.quantity)}</span>}
        {editable && <button className="icon-button" type="button" disabled={!online || pending} aria-label={`Remove ${line.product.name}`}
          onClick={() => setLines((current) => current.filter((row) => row !== line))}><Trash2 size={16} /></button>}
      </li>)}</ul>}
      {order?.kitchenTicket && <p>Kitchen · {order.kitchenTicket.stationName} <Status value={order.kitchenTicket.status} /></p>}
      {isOpen && order && !dirty && !confirm && canWrite && order.kitchenTicket?.version !== order.version &&
        <KitchenDispatch token={token} scope={scope} online={online} orderId={order.id} version={order.version} updated={retry} />}
      {confirm === 'transfer' && <Field label="Destination table">
        <select value={destination} disabled={pending} onChange={(event) => setDestination(event.target.value)}>
          <option value="">Choose an available table</option>
          {destinations.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </Field>}
    </div>
    {confirm === 'discard' ? <div className="modal-actions">
        <button type="button" className="button" onClick={() => setConfirm(undefined)}>Keep editing</button>
        <button type="button" className="button button-primary" onClick={close}>Discard changes</button>
      </div> : confirm === 'cancel' ? <div className="modal-actions">
        <button type="button" className="button" disabled={pending} onClick={() => setConfirm(undefined)}>Keep order</button>
        <button type="button" className="button button-primary" disabled={!online || pending} onClick={() => void update('cancel')}>Confirm cancellation</button>
      </div> : confirm === 'transfer' ? <div className="modal-actions">
        <button type="button" className="button" disabled={pending} onClick={() => setConfirm(undefined)}>Keep table</button>
        <button type="button" className="button button-primary" disabled={!online || pending || !destination}
          onClick={() => void update('transfer')}>Confirm transfer</button>
      </div> : isOpen && <div className="modal-actions flex-wrap">
        {canWrite && order && <button className="button" type="button" disabled={!online || pending || dirty}
          onClick={() => setConfirm('cancel')}>Cancel order</button>}
        {canWrite && order && !dirty && destinations.length > 0 && <button type="button" className="button" disabled={!online || pending}
          onClick={() => setConfirm('transfer')}>Transfer table</button>}
        {canEdit && (dirty || !order) && <button className="button button-primary" type="button" disabled={!online || !valid || pending}
          onClick={() => void update()}>{pending ? 'Saving…' : 'Hold order'}</button>}
        {canWrite && order && !dirty && <button className="button button-primary" type="button" disabled={!online || pending}
          onClick={() => { close(); checkout(order.id, table.name) }}>Checkout</button>}
      </div>}
  </Modal>
}

export function RestaurantCheckout(props: Props & { id: string }) {
  const order = useOrder(props, props.id, true)
  const [showReceipt, setShowReceipt] = useState(false)
  const { token, scope, online } = props
  const loading = order.isPending || (order.isFetching && !order.isFetchedAfterMount)
  if (!loading && !order.isError && order.data?.status === 'open') {
    return <SaleCheckout key={order.dataUpdatedAt} {...props} heldOrder={order.data} onReceiptClose={() => void order.refetch()} />
  }
  const saleId = order.data?.saleId
  return <section className="page">
    <div className="page-heading"><h1>{order.data ? `Checkout · ${order.data.tableName}` : 'Table checkout'}</h1></div>
    {loading && online && <Skeleton className="table-skeleton" />}
    {!online && <p className="notice notice-error">Reconnect to load this order.</p>}
    {order.isError && <ErrorNotice error={order.error} retry={() => void order.refetch()} />}
    {!loading && order.data && <p role="status">This order is {order.data.status}.</p>}
    {saleId && scope.business.permissions.includes('sales.read') && <button type="button" className="button" disabled={!online}
      onClick={() => setShowReceipt(true)}>Open receipt</button>}
    {saleId && showReceipt && <SaleReceiptLookup token={token} scope={scope} saleId={saleId} onClose={() => setShowReceipt(false)} />}
  </section>
}
