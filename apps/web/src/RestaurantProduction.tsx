import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Boxes, Plus } from 'lucide-react'
import { businessDate, endpoint, localDay, money, quantity, request, type Page, type WorkspaceScope } from './api'
import { SearchBox, TablePage, useCommandId, useRefreshInventory } from './InventoryCommon'
import { WastageHistory } from './ProductionWastage'
import { ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Context = { token: string; scope: WorkspaceScope }
type Recipe = { productId: string; name: string; sku: string; recipeVersion: number }
type Order = {
  id: string; name: string; sku: string; recipeVersion: number; scheduledDate: string; plannedQuantity: string;
  actualQuantity: string | null; status: 'planned' | 'posted' | 'canceled'; resolvedAt: string | null; cost: string | null
}
type Detail = Order & { movements: {
  id: string; name: string; sku: string; quantity: string; cost: string | null; movementType: string; batches: string[]
}[] }
const resource = 'restaurant/production'
const whole = /^[1-9]\d{0,8}$/

export default function RestaurantProduction({ token, scope }: Context) {
  const { business, warehouse } = scope
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const [planning, setPlanning] = useState(false)
  const [selected, setSelected] = useState<string>()
  const cache = useQueryClient()
  const refreshInventory = useRefreshInventory(business.id)
  const costVisible = business.permissions.includes('products.cost')
  const writable = business.permissions.includes('inventory.write')
  const key = ['restaurant-production', business.id, warehouse.id]
  const orders = useQuery({
    queryKey: [...key, page, status],
    queryFn: ({ signal }) => request<Page<Order>>(token,
      endpoint(business.id, resource, { warehouseId: warehouse.id, status: status || undefined, page }), { signal }),
  })

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><Boxes size={14} /> Inventory</p><h1>Production orders</h1>
        <p className="page-subtitle">{warehouse.name}</p></div>
      {writable && <button type="button" className="button button-primary" onClick={() => setPlanning(true)}>
        <Plus size={16} /> Plan production
      </button>}
    </div>
    <article className="card">
      <div className="table-toolbar"><Field label="Status">
        <select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
          <option value="">All orders</option><option value="planned">Planned</option>
          <option value="posted">Posted</option><option value="canceled">Canceled</option>
        </select>
      </Field></div>
      <TablePage data={orders.data} loading={orders.isPending} error={orders.error} retry={() => void orders.refetch()}
        page={page} setPage={setPage} headers={['Menu item', 'Scheduled date', 'Planned', 'Actual yield', 'Status', ...(costVisible ? ['Cost'] : []), 'Actions']}
        render={orders.data?.items.map((order) => <tr key={order.id}>
          <th scope="row">{order.name}<small className="receipt-sku">{order.sku}</small></th><td>{order.scheduledDate}</td>
          <td>{quantity(order.plannedQuantity)}</td><td>{order.actualQuantity ? quantity(order.actualQuantity) : '—'}</td>
          <td><Status value={order.status} /></td>
          {costVisible && <td>{order.cost === null ? '—' : money(order.cost, business.currency)}</td>}
          <td><button type="button" className="text-button" onClick={() => setSelected(order.id)}>View order</button></td>
        </tr>)} />
    </article>
    {planning && <PlanProduction token={token} scope={scope} close={() => setPlanning(false)} saved={(id) => {
      setPlanning(false)
      setStatus('')
      setPage(1)
      setSelected(id)
      void cache.invalidateQueries({ queryKey: key })
    }} />}
    {selected && <ProductionDetail token={token} scope={scope} orderId={selected} writable={writable}
      close={() => setSelected(undefined)} changed={async (posted) => {
        await Promise.all([
          cache.invalidateQueries({ queryKey: key }),
          ...(posted ? [refreshInventory(), cache.invalidateQueries({ queryKey: ['restaurant-order', business.id] })] : []),
        ])
      }} />}
  </section>
}

function PlanProduction({ token, scope, close, saved }: Context & { close: () => void; saved: (id: string) => void }) {
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Recipe>()
  const [planned, setPlanned] = useState('1')
  const [date, setDate] = useState(() => localDay(scope.business.timeZone))
  const commandId = useCommandId()
  const recipes = useQuery({
    queryKey: ['production-recipes', scope.business.id, search.trim()],
    queryFn: ({ signal }) => request<Recipe[]>(token,
      endpoint(scope.business.id, `${resource}/recipes`, { q: search.trim() }), { signal }),
    enabled: !selected,
  })
  const plan = useMutation({
    mutationFn: (body: { warehouseId: string; productId: string; recipeVersion: number; quantity: string; scheduledDate: string }) =>
      request<{ id: string }>(token, endpoint(scope.business.id, resource), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      }),
    onSuccess: ({ id }) => saved(id),
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selected || !whole.test(planned) || plan.isPending) return
    plan.mutate({ warehouseId: scope.warehouse.id, productId: selected.productId, recipeVersion: selected.recipeVersion,
      quantity: planned, scheduledDate: date })
  }

  return <Modal title="Plan production" description={scope.warehouse.name} onClose={close} closeDisabled={plan.isPending}>
    <form onSubmit={submit}>
      <fieldset className="panel-notice phase3-form" disabled={plan.isPending}>
        {selected ? <div className="flex items-center justify-between gap-3"><strong>{selected.name} · {selected.sku}</strong>
          <button className="text-button" type="button" onClick={() => { setSelected(undefined); plan.reset(); void recipes.refetch() }}>Change recipe</button></div> :
          <div className="phase3-picker"><SearchBox label="Find recipes" value={search} onChange={setSearch} />
            {recipes.isPending && <Skeleton className="table-skeleton" />}
            {recipes.isError && <ErrorNotice error={recipes.error} retry={() => void recipes.refetch()} />}
            {recipes.data?.length === 0 && <p>No active recipes match.</p>}
            {recipes.data?.map((recipe) => <button className="result-button" key={recipe.productId} type="button"
              onClick={() => setSelected(recipe)}><Plus size={15} /><span>{recipe.name}<small>{recipe.sku}</small></span></button>)}
          </div>}
        <Field label="Scheduled date"><input type="date" required value={date} onChange={(event) => setDate(event.target.value)} /></Field>
        <Field label="Planned quantity"><input required inputMode="numeric" pattern={whole.source.slice(1, -1)} maxLength={9} value={planned}
          onChange={(event) => setPlanned(event.target.value)} /></Field>
      </fieldset>
      {plan.isError && <div className="panel-notice"><ErrorNotice error={plan.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={close} disabled={plan.isPending}>Close</button>
        <button type="submit" className="button button-primary"
          disabled={!selected || !whole.test(planned) || !date || plan.isPending}>Save plan</button>
      </div>
    </form>
  </Modal>
}

function ProductionDetail({ token, scope, orderId, writable, close, changed }: Context & {
  orderId: string; writable: boolean; close: () => void; changed: (posted: boolean) => Promise<void>
}) {
  const { business, warehouse } = scope
  const order = useQuery({
    queryKey: ['restaurant-production', business.id, warehouse.id, 'detail', orderId],
    queryFn: ({ signal }) => request<Detail>(token, endpoint(business.id, `${resource}/${orderId}`), { signal }),
  })
  const [action, setAction] = useState<'post' | 'cancel'>()
  const [yieldUnits, setYieldUnits] = useState('')
  const resolve = useMutation({
    mutationFn: (command: 'post' | 'cancel') => request(token, endpoint(business.id, `${resource}/${orderId}/${command}`), {
      method: 'POST', ...(command === 'post' && { body: JSON.stringify({ quantity: yieldUnits }) }),
    }),
    onSuccess: async (_response, command) => {
      await changed(command === 'post')
      setAction(undefined)
    },
  })
  const data = order.data
  const costVisible = business.permissions.includes('products.cost')
  return <Modal title="Production order" description={data ? `${data.name} · ${data.sku}` : warehouse.name}
    onClose={close} closeDisabled={resolve.isPending}>
    <div className="panel-notice phase3-form">
      {order.isPending && <Skeleton className="table-skeleton" />}
      {order.isError && <ErrorNotice error={order.error} retry={() => void order.refetch()} />}
      {resolve.isError && <ErrorNotice error={resolve.error} />}
      {data && <>
        <div><Status value={data.status} /></div>
        <dl className="grid gap-2 sm:grid-cols-2">
          <div><dt>Scheduled date</dt><dd>{data.scheduledDate}</dd></div>
          <div><dt>Recipe version</dt><dd>{data.recipeVersion}</dd></div>
          <div><dt>Planned quantity</dt><dd>{quantity(data.plannedQuantity)}</dd></div>
          {data.actualQuantity && <div><dt>Actual yield</dt><dd>{quantity(data.actualQuantity)}</dd></div>}
          {data.resolvedAt && <div><dt>Resolved</dt><dd>{businessDate(data.resolvedAt, business.timeZone)}</dd></div>}
          {data.cost !== null && <div><dt>Production cost</dt><dd>{money(data.cost, business.currency)}</dd></div>}
        </dl>
      </>}
      {action === 'post' && <Field label="Actual yield">
        <input inputMode="numeric" maxLength={9} value={yieldUnits} onChange={(event) => setYieldUnits(event.target.value)} disabled={resolve.isPending} />
      </Field>}
      {action === 'cancel' && <p>Cancel this plan and leave inventory as it is?</p>}
    </div>
    {!!data?.movements.length && <div className="table-scroll"><table className="data-table" aria-label="Production movements">
      <thead><tr><th scope="col">Product</th><th scope="col">Movement</th><th scope="col">Quantity</th>
        <th scope="col">Batches</th>{costVisible && <th scope="col">Cost</th>}</tr></thead>
      <tbody>{data.movements.map((movement) => <tr key={movement.id}>
        <th scope="row">{movement.name}<small className="receipt-sku">{movement.sku}</small></th>
        <td>{movement.movementType === 'recipe_consume' ? 'Consumed' : 'Prepared'}</td>
        <td>{quantity(movement.quantity)}</td><td>{movement.batches.join(', ') || '—'}</td>
        {costVisible && <td>{movement.cost === null ? '—' : money(movement.cost, business.currency)}</td>}
      </tr>)}</tbody>
    </table></div>}
    {data?.status === 'posted' && <WastageHistory token={token} scope={scope} orderId={orderId} />}
    <div className="modal-actions">
      <button className="button" type="button" disabled={resolve.isPending} onClick={() => {
        if (action) { setAction(undefined); resolve.reset() } else close()
      }}>{action ? 'Back' : 'Close'}</button>
      {writable && data?.status === 'planned' && (action ?
        <button className="button button-primary" type="button"
          disabled={resolve.isPending || (action === 'post' && !whole.test(yieldUnits))}
          onClick={() => resolve.mutate(action)}>{action === 'post' ? 'Post to stock' : 'Confirm cancellation'}</button> : <>
          <button className="button" type="button" onClick={() => setAction('cancel')}>Cancel plan</button>
          <button className="button button-primary" type="button" onClick={() => {
            setYieldUnits(data.plannedQuantity.split('.')[0] ?? '')
            setAction('post')
          }}>Record yield</button>
        </>)}
    </div>
  </Modal>
}
