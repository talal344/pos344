import { useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { endpoint, request, type Product, type WorkspaceScope } from './api'
import { decimalCost, ProductPicker } from './InventoryCommon'
import { ErrorNotice, Field, Modal } from './ui'

type Style = { id: string; name: string; code: string; version: number }
type Mode = 'edit' | 'link' | 'bulk'
const titles = { edit: 'Edit apparel style', link: 'Link existing SKU', bulk: 'Add variants in bulk' }
const descriptions = {
  edit: 'Update the style name and code.',
  link: 'Assign a size and color to an existing SKU.',
  bulk: 'Create all rows in one operation.',
}

export function ApparelMaintenance({ token, scope, style, changed }: {
  token: string; scope: WorkspaceScope; style: Style; changed: (message: string) => void
}) {
  const [mode, setMode] = useState<Mode>()
  const [editing, setEditing] = useState(style)
  const [product, setProduct] = useState<Product>()
  const [rows, setRows] = useState(2)
  const { business, warehouse } = scope
  const path = `apparel/styles/${style.id}`
  const save = useMutation({
    mutationFn: ({ mode, body }: { mode: Mode; body: object }) => {
      const resource = mode === 'edit' ? path : `${path}/variants/${mode}`
      return request(token, endpoint(business.id, resource), { method: mode === 'edit' ? 'PATCH' : 'POST', body: JSON.stringify(body) })
    },
    onSuccess: (_result, { mode }) => {
      setMode(undefined)
      changed(mode === 'edit' ? 'Style updated.' : mode === 'link' ? 'SKU linked.' : 'Variants created.')
    },
  })

  function open(next: Mode) {
    save.reset()
    setProduct(undefined)
    setRows(2)
    setEditing(style)
    setMode(next)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!mode || save.isPending || (mode === 'link' && !product)) return
    const form = new FormData(event.currentTarget)
    const value = (key: string) => String(form.get(key) ?? '').trim()
    if (mode === 'edit') save.mutate({ mode, body: { name: value('name'), code: value('code'), version: editing.version } })
    else if (mode === 'link' && product) save.mutate({ mode, body: { productId: product.id, size: value('size'), color: value('color') } })
    else if (mode === 'bulk') {
      const items = Array.from({ length: rows }, (_, index) => ({
        size: value(`size-${index}`), color: value(`color-${index}`), sku: value(`sku-${index}`),
        barcode: value(`barcode-${index}`) || null, price: value(`price-${index}`),
        ...(value(`cost-${index}`) ? { cost: value(`cost-${index}`) } : {}),
      }))
      save.mutate({ mode, body: { items } })
    }
  }

  return <>
    {(Object.keys(titles) as Mode[]).map((action) =>
      <button key={action} type="button" className="button" onClick={() => open(action)}>{titles[action]}</button>)}
    {mode && <Modal title={titles[mode]} description={descriptions[mode]} onClose={() => { if (!save.isPending) setMode(undefined) }}>
      <form onSubmit={submit}>
        <div className="panel-notice">
          {mode === 'edit' && <div className="form-grid">
            <Field label="Style name"><input name="name" defaultValue={editing.name} required maxLength={70} disabled={save.isPending} /></Field>
            <Field label="Style code"><input name="code" defaultValue={editing.code} required maxLength={48} disabled={save.isPending} /></Field>
          </div>}
          {mode === 'link' && <>
            {product ? <div className="page-actions"><strong>{product.name} · {product.sku}</strong>
              <button type="button" className="button button-sm" onClick={() => setProduct(undefined)} disabled={save.isPending}>Change SKU</button></div>
              : <ProductPicker token={token} businessId={business.id} warehouseId={warehouse.id} selected={[]} add={setProduct} />}
            <div className="form-grid">
              <Field label="Size"><input name="size" required maxLength={20} disabled={save.isPending} /></Field>
              <Field label="Color"><input name="color" required maxLength={24} disabled={save.isPending} /></Field>
            </div>
          </>}
          {mode === 'bulk' && <>
            {Array.from({ length: rows }, (_, index) => <fieldset className="phase3-line" key={index} disabled={save.isPending}>
              <legend>Variant {index + 1}</legend>
              <div className="form-grid">
                <Field label="Size"><input name={`size-${index}`} maxLength={20} required /></Field>
                <Field label="Color"><input name={`color-${index}`} maxLength={24} required /></Field>
                <Field label="SKU"><input name={`sku-${index}`} maxLength={64} required /></Field>
                <Field label="Barcode"><input name={`barcode-${index}`} maxLength={80} /></Field>
                <Field label="Retail price"><input name={`price-${index}`} inputMode="decimal" pattern={decimalCost} required /></Field>
                {business.permissions.includes('products.cost') &&
                  <Field label="Purchase cost"><input name={`cost-${index}`} inputMode="decimal" pattern={decimalCost} /></Field>}
              </div>
            </fieldset>)}
            <div className="page-actions">
              <button type="button" className="button" disabled={rows >= 30 || save.isPending} onClick={() => setRows(rows + 1)}>Add row</button>
              {rows > 1 && <button type="button" className="button" disabled={save.isPending} onClick={() => setRows(rows - 1)}>Remove last row</button>}
            </div>
          </>}
          {save.isError && <ErrorNotice error={save.error} />}
        </div>
        <div className="modal-actions"><button className="button button-primary" type="submit" disabled={save.isPending || (mode === 'link' && !product)}>
          {mode === 'edit' ? 'Save changes' : mode === 'link' ? 'Link SKU' : 'Create variants'}
        </button></div>
      </form>
    </Modal>}
  </>
}
