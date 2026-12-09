import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Boxes } from 'lucide-react'
import { businessDate, endpoint, money, quantity, request, type Page, type WorkspaceScope } from './api'
import { TablePage, useCommandId, useRefreshInventory } from './InventoryCommon'
import { ErrorNotice, Field, Modal } from './ui'

type Context = { token: string; scope: WorkspaceScope }
type Wastage = {
  id: string; number: string; orderId: string; name: string; sku: string; quantity: string; reason: string;
  cost: string | null; createdAt: string; reversesId: string | null; reversedById: string | null
}
const resource = 'restaurant/production'
const whole = /^[1-9]\d{0,8}$/

export default function RestaurantWastage({ token, scope }: Context) {
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Boxes size={14} /> Inventory</p>
      <h1>Production wastage</h1><p className="page-subtitle">{scope.warehouse.name}</p></div></div>
    <article className="card"><WastageHistory token={token} scope={scope} /></article>
  </section>
}

export function WastageHistory({ token, scope, orderId }: Context & { orderId?: string }) {
  const { business, warehouse } = scope
  const [page, setPage] = useState(1)
  const [command, setCommand] = useState<'record' | Wastage>()
  const query = useQuery({
    queryKey: ['production-wastage', business.id, warehouse.id, orderId, page],
    queryFn: ({ signal }) => request<Page<Wastage>>(token,
      endpoint(business.id, `${resource}/wastage`, { warehouseId: warehouse.id, orderId, page }), { signal }),
  })
  const writable = business.permissions.includes('inventory.write')
  const costVisible = business.permissions.includes('products.cost')
  return <>
    {orderId && <div className="table-toolbar justify-between"><h3>Production wastage</h3>
      {writable && <button className="button" type="button" onClick={() => setCommand('record')}>Record wastage</button>}
    </div>}
    <TablePage data={query.data} loading={query.isPending} error={query.error} retry={() => void query.refetch()}
      page={page} setPage={setPage}
      headers={['Document', ...(!orderId ? ['Product'] : []), 'Quantity', 'Reason', 'Date', 'Status', ...(costVisible ? ['Value'] : []), ...(writable ? ['Actions'] : [])]}
      render={query.data?.items.map((row) => <tr key={row.id}>
        <th scope="row">{row.number}</th>
        {!orderId && <td>{row.name}<small className="receipt-sku">{row.sku}</small></td>}
        <td>{quantity(row.quantity)}</td><td>{row.reason}</td><td>{businessDate(row.createdAt, business.timeZone)}</td>
        <td>{row.reversesId ? 'Reversal' : row.reversedById ? 'Reversed' : 'Posted'}</td>
        {costVisible && <td>{row.cost === null ? '—' : money(row.cost, business.currency)}</td>}
        {writable && <td>{!row.reversesId && !row.reversedById && <button className="text-button" type="button"
          onClick={() => setCommand(row)}>Reverse wastage</button>}</td>}
      </tr>)} />
    {command === 'record' && orderId && <WastageForm token={token} scope={scope} orderId={orderId}
      close={() => setCommand(undefined)} />}
    {command && command !== 'record' && <WastageForm token={token} scope={scope} orderId={command.orderId} original={command}
      close={() => setCommand(undefined)} />}
  </>
}

function WastageForm({ token, scope, orderId, original, close }: Context & {
  orderId: string; original?: Wastage; close: () => void
}) {
  const { business } = scope
  const [units, setUnits] = useState('')
  const [reason, setReason] = useState('')
  const commandId = useCommandId()
  const cache = useQueryClient()
  const refreshInventory = useRefreshInventory(business.id)
  const submit = useMutation({
    mutationFn: (body: { reason: string; quantity?: string }) => request(token,
      endpoint(business.id, `${resource}/${orderId}/wastage${original ? `/${original.id}/reverse` : ''}`),
      { method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }) }),
    onSuccess: async () => {
      await Promise.all([refreshInventory(), cache.invalidateQueries({ queryKey: ['production-wastage', business.id] }),
        cache.invalidateQueries({ queryKey: ['restaurant-order', business.id] })])
      close()
    },
  })
  const valid = !!reason.trim() && (!!original || whole.test(units))
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (valid && !submit.isPending) submit.mutate({ reason: reason.trim(), ...(!original && { quantity: units }) })
  }
  return <Modal title={original ? 'Reverse wastage' : 'Record wastage'}
    description={original ? `${original.number} · Restore ${quantity(original.quantity)} units of ${original.name}` : 'Remove finished stock from this production warehouse.'}
    onClose={close} closeDisabled={submit.isPending}>
    <form onSubmit={save}>
      <fieldset className="panel-notice phase3-form" disabled={submit.isPending}>
        {!original && <Field label="Wasted quantity"><input required inputMode="numeric" maxLength={9} value={units}
          onChange={(event) => setUnits(event.target.value)} /></Field>}
        <Field label="Reason"><textarea required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        {submit.isError && <ErrorNotice error={submit.error} />}
      </fieldset>
      <div className="modal-actions"><button type="button" className="button" disabled={submit.isPending} onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!valid || submit.isPending}>
          {original ? 'Confirm reversal' : 'Post wastage'}
        </button></div>
    </form>
  </Modal>
}
