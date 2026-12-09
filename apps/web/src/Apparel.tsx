import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Plus, Search, Shirt } from 'lucide-react'
import { endpoint, money, quantity, request, type WorkspaceScope } from './api'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'
import { ApparelMaintenance } from './ApparelMaintenance'

type Style = { id: string; code: string; name: string; version: number }
type Variant = {
  productId: string; sku: string; barcode: string | null; size: string; color: string
  price: string; stock: string; status: 'active' | 'archived'
}
type Listing<T> = { items: T[]; hasMore: boolean }
type Props = { token: string; scope: WorkspaceScope; openProduct: (id: string) => void }

function Pages({ page, setPage, hasMore }: { page: number; setPage: (page: number) => void; hasMore?: boolean }) {
  if (page === 1 && !hasMore) return null
  return <div className="table-footer"><span>Page {page}</span><div>
    <button className="button button-sm" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
    <button className="button button-sm" type="button" disabled={!hasMore} onClick={() => setPage(page + 1)}>Next</button>
  </div></div>
}

export default function Apparel(props: Props) {
  const { token, scope: { business } } = props
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Style>()
  const [creating, setCreating] = useState(false)
  const client = useQueryClient()
  const write = business.permissions.includes('products.write')
  const styles = useQuery({
    queryKey: ['apparel-styles', business.id, search.trim(), page],
    queryFn: ({ signal }) => request<Listing<Style & { variantCount: number }>>(token,
      endpoint(business.id, 'apparel/styles', { q: search.trim(), page }), { signal }),
    enabled: !selected,
  })
  const create = useMutation({
    mutationFn: (body: { name: string; code: string }) => request<Style>(token, endpoint(business.id, 'apparel/styles'),
      { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: (style) => {
      setCreating(false)
      setSelected(style)
      void client.invalidateQueries({ queryKey: ['apparel-styles', business.id] })
    },
  })

  function createStyle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (create.isPending) return
    const data = new FormData(event.currentTarget)
    create.mutate({ name: String(data.get('name') ?? '').trim(), code: String(data.get('code') ?? '').trim() })
  }

  if (selected) return <StyleVariants key={selected.id} {...props} style={selected} back={() => setSelected(undefined)} />

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Shirt size={14} /> Products <span>/</span> Catalog</p>
      <h1>Apparel styles</h1></div>
      {write && <button type="button" className="button button-primary" onClick={() => { create.reset(); setCreating(true) }}><Plus size={16} />Add style</button>}
    </div>
    <article className="card">
      <div className="table-toolbar"><label className="search-control"><Search size={16} /><input type="search" aria-label="Search styles"
        placeholder="Style name or code" maxLength={120} value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} /></label></div>
      {styles.isPending && <Skeleton className="table-skeleton" />}
      {styles.isError && <ErrorNotice error={styles.error} retry={() => void styles.refetch()} />}
      {styles.data?.items.length === 0 && <Empty title="No styles found" />}
      {!!styles.data?.items.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Style</th><th scope="col">Style code</th><th scope="col">Variants</th></tr></thead>
        <tbody>{styles.data.items.map((style) => <tr key={style.id}>
          <td><button className="text-button" type="button" onClick={() => setSelected(style)}>{style.name}</button></td>
          <td>{style.code}</td><td>{style.variantCount}</td>
        </tr>)}</tbody>
      </table></div>}
      <Pages page={page} setPage={setPage} hasMore={styles.data?.hasMore} />
    </article>
    {creating && <Modal title="Add apparel style" description="Group related sizes and colors under a style." onClose={() => { if (!create.isPending) setCreating(false) }}>
      <form className="space-y-3" onSubmit={createStyle}>
        <Field label="Style name"><input name="name" required maxLength={70} /></Field>
        <Field label="Style code"><input name="code" required maxLength={48} /></Field>
        {create.isError && <ErrorNotice error={create.error} />}
        <div className="modal-actions">
          <button className="button" type="button" disabled={create.isPending} onClick={() => setCreating(false)}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={create.isPending}>{create.isPending ? 'Saving…' : 'Save style'}</button>
        </div>
      </form>
    </Modal>}
  </section>
}

function StyleVariants({ token, scope, openProduct, style, back }: Props & { style: Style; back: () => void }) {
  const { business, warehouse } = scope
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const [message, setMessage] = useState('')
  const client = useQueryClient()
  const write = business.permissions.includes('products.write')
  const cost = business.permissions.includes('products.cost')
  const path = `apparel/styles/${style.id}/variants`
  const variants = useQuery({
    queryKey: ['products', business.id, 'apparel', style.id, warehouse.id, page],
    queryFn: ({ signal }) => request<Listing<Variant> & { style: Style }>(token, endpoint(business.id, path, { warehouseId: warehouse.id, page }), { signal }),
  })
  const currentStyle = variants.data?.style ?? style
  function changed(note: string) {
    setMessage(note)
    for (const resource of ['apparel-styles', 'products', 'sale-products', 'stock-workspace', 'dashboard']) {
      void client.invalidateQueries({ queryKey: [resource, business.id] })
    }
  }
  const create = useMutation({
    mutationFn: (body: { size: string; color: string; sku: string; barcode: string | null; price: string; cost?: string }) =>
      request<{ productId: string }>(token, endpoint(business.id, path), { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      setAdding(false)
      changed('Variant added.')
    },
  })

  function addVariant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (create.isPending) return
    const data = new FormData(event.currentTarget)
    const value = (key: string) => String(data.get(key) ?? '').trim()
    create.mutate({
      size: value('size'), color: value('color'), sku: value('sku'),
      barcode: value('barcode') || null, price: value('price'), ...(cost && value('cost') ? { cost: value('cost') } : {}),
    })
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Shirt size={14} /> Products <span>/</span> Apparel Styles</p>
      <h1>{currentStyle.name}</h1><p className="page-subtitle">{currentStyle.code}<span className="light-dot" />{warehouse.name}</p></div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" onClick={back}><ArrowLeft size={16} />All styles</button>
        {write && <button type="button" className="button button-primary" onClick={() => { create.reset(); setAdding(true); setMessage('') }}><Plus size={16} />Add variant</button>}
        {write && <ApparelMaintenance token={token} scope={scope} style={currentStyle} changed={changed} />}
      </div>
    </div>
    {message && <p className="notice notice-success" role="status">{message}</p>}
    <article className="card">
      {variants.isPending && <Skeleton className="table-skeleton" />}
      {variants.isError && <ErrorNotice error={variants.error} retry={() => void variants.refetch()} />}
      {variants.data?.items.length === 0 && <Empty title="No variants yet" />}
      {!!variants.data?.items.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">SKU</th><th scope="col">Size</th><th scope="col">Color</th><th scope="col">Barcode</th>
          <th scope="col">Retail price</th><th scope="col">Stock</th><th scope="col">Status</th></tr></thead>
        <tbody>{variants.data.items.map((variant) => <tr key={variant.productId}>
          <td><button type="button" className="text-button" onClick={() => openProduct(variant.productId)}>{variant.sku}</button></td>
          <td>{variant.size}</td><td>{variant.color}</td><td>{variant.barcode ?? '—'}</td>
          <td>{money(variant.price, business.currency)}</td><td>{quantity(variant.stock)}</td><td><Status value={variant.status} /></td>
        </tr>)}</tbody>
      </table></div>}
      <Pages page={page} setPage={setPage} hasMore={variants.data?.hasMore} />
    </article>
    {adding && <Modal title="Add apparel variant" description="Create a SKU with its own retail price and stock." onClose={() => { if (!create.isPending) setAdding(false) }}>
      <form className="space-y-3" onSubmit={addVariant}>
        <div className="form-grid">
          <Field label="Size"><input name="size" required maxLength={20} /></Field>
          <Field label="Color"><input name="color" required maxLength={24} /></Field>
          <Field label="SKU"><input name="sku" required maxLength={64} /></Field>
          <Field label="Barcode"><input name="barcode" maxLength={80} /></Field>
          <Field label="Retail price"><input name="price" inputMode="decimal" required pattern="[0-9]{1,12}(\.[0-9]{1,2})?" /></Field>
          {cost && <Field label="Purchase cost"><input name="cost" inputMode="decimal" pattern="[0-9]{1,12}(\.[0-9]{1,2})?" /></Field>}
        </div>
        {create.isError && <ErrorNotice error={create.error} />}
        <div className="modal-actions">
          <button className="button" type="button" disabled={create.isPending} onClick={() => setAdding(false)}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={create.isPending}>{create.isPending ? 'Saving…' : 'Save variant'}</button>
        </div>
      </form>
    </Modal>}
  </section>
}
