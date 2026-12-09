import { enabledIndustryModules } from './industry'
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { createColumnHelper, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Archive, ArrowLeft, ChevronLeft, ChevronRight, Package, Pencil, Plus, RefreshCw, Search } from 'lucide-react'
import { endpoint, money, quantity, request } from './api'
import type { Catalog, Page, Product, WorkspaceScope } from './api'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Props = { token: string; scope: WorkspaceScope }
const columns = createColumnHelper<Product>()

export function Products({ token, scope, query, setQuery, add, edit }: Props & {
  query: string; setQuery: (value: string) => void; add?: () => void; edit: (id: string) => void
}) {
  const [status, setStatus] = useState('active')
  const [categoryId, setCategoryId] = useState('')
  const [page, setPage] = useState(1)
  const { business, warehouse } = scope
  const catalog = useCatalog(token, business.id)
  const products = useQuery({
    queryKey: ['products', business.id, warehouse.id, query, status, categoryId, page],
    queryFn: ({ signal }) => request<Page<Product>>(token, endpoint(business.id, 'products', {
      q: query, status, categoryId, page, limit: 20, warehouseId: warehouse.id,
    }), { signal }),
  })

  const categoryNames = useMemo(() => new Map(catalog.data?.categories.map((category) => [category.id, category.name])), [catalog.data])
  const definitions = useMemo(() => [
    columns.accessor('name', { header: 'Product', cell: ({ row }) => <button className="table-title-button" type="button" onClick={() => edit(row.original.id)}>
      <span className="stock-icon"><Package size={16} /></span><span><strong>{row.original.name}</strong><small>{row.original.sku}</small></span>
    </button> }),
    columns.accessor('barcode', { header: 'Barcode', cell: ({ getValue }) => getValue() || '—' }),
    columns.accessor('categoryId', { header: 'Category', cell: ({ getValue }) => categoryNames.get(getValue() ?? '') || '—' }),
    columns.accessor('price', { header: () => <span className="numeric-label">Retail price</span>, cell: ({ getValue }) => <span className="numeric-label">{money(getValue(), business.currency)}</span> }),
    columns.accessor('stock', { header: () => <span className="numeric-label">In stock</span>, cell: ({ getValue }) => <span className="numeric-label">{getValue() === null ? '—' : quantity(getValue() ?? '0')}</span> }),
    columns.accessor('status', { header: 'Status', cell: ({ getValue }) => <Status value={getValue()} /> }),
    columns.display({ id: 'action', header: '', cell: ({ row }) => <button className="icon-button small-icon-button" type="button" aria-label={`${add ? 'Edit' : 'View'} ${row.original.name}`} onClick={() => edit(row.original.id)}>{add ? <Pencil size={15} /> : <ArrowLeft className="rotate-180" size={15} />}</button> }),
  ], [add, business.currency, categoryNames, edit])

  const table = useReactTable({ data: products.data?.items ?? [], columns: definitions, getCoreRowModel: getCoreRowModel() })
  const total = products.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / (products.data?.limit ?? 20)))

  useEffect(() => {
    if (products.data && page > lastPage) setPage(lastPage)
  }, [lastPage, page, products.data])
  useEffect(() => setPage(1), [query])

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><Package size={14} /> Products <span>/</span> Catalog</p><h1>All products</h1><p className="page-subtitle">Catalog and stock in {warehouse.name}</p></div>
      <div className="page-actions"><button type="button" className="button" onClick={() => void products.refetch()} disabled={products.isFetching}><RefreshCw size={15} /> Refresh</button>
        {add && <button className="button button-primary" type="button" onClick={add}><Plus size={17} /> Add product</button>}
      </div>
    </div>
    <article className="card catalog-card">
      <div className="table-toolbar">
        <label className="search-control"><Search size={17} /><input type="search" aria-label="Search products" placeholder="Search by name, SKU, or barcode" maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <select aria-label="Filter product category" value={categoryId} onChange={(event) => { setCategoryId(event.target.value); setPage(1) }}>
          <option value="">All categories</option>{catalog.data?.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
        </select>
        <select aria-label="Filter product status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1) }}>
          <option value="active">Active</option><option value="archived">Archived</option><option value="all">All statuses</option>
        </select>
      </div>
      {catalog.isError && <div className="panel-notice"><ErrorNotice error={catalog.error} retry={() => void catalog.refetch()} /></div>}
      {products.isPending && <Skeleton className="table-skeleton" />}
      {products.isError && <div className="panel-notice"><ErrorNotice error={products.error} retry={() => void products.refetch()} /></div>}
      {products.data && products.data.items.length === 0 && <Empty title="No products found" description={query ? 'Try a different search or category.' : 'Products matching this filter will appear here.'} action={add && !query ? <button className="button" type="button" onClick={add}><Plus size={15} /> Add product</button> : undefined} />}
      {products.data && products.data.items.length > 0 && <div className="table-scroll">
        <table className="data-table">
          <thead>{table.getHeaderGroups().map((group) => <tr key={group.id}>{group.headers.map((header) => <th key={header.id} scope="col">{header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}</th>)}</tr>)}</thead>
          <tbody>{table.getRowModel().rows.map((row) => <tr key={row.original.id}>{row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody>
        </table>
      </div>}
      {products.data && <div className="table-footer"><span>{quantity(total)} {total === 1 ? 'product' : 'products'}</span>
        <div><button className="icon-button" type="button" aria-label="Previous product page" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button><span>Page {page} of {lastPage}</span><button className="icon-button" type="button" aria-label="Next product page" disabled={page >= lastPage} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button></div>
      </div>}
    </article>
  </section>
}

export function useCatalog(token: string, businessId: string) {
  return useQuery({
    queryKey: ['catalog', businessId],
    queryFn: ({ signal }) => request<Catalog>(token, endpoint(businessId, 'catalog'), { signal }),
  })
}

const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount with up to two decimals.')
const productForm = z.object({
  name: z.string().trim().min(1, 'Enter a product name.').max(120),
  sku: z.string().trim().min(1, 'Enter an SKU.').max(64),
  barcode: z.string().trim().max(80),
  description: z.string().trim().max(2000),
  categoryId: z.string(),
  brandId: z.string(),
  unitId: z.string(),
  price: amount,
  cost: amount,
  reorderLevel: z.string().regex(/^\d{1,9}(\.\d{1,3})?$/, 'Enter a quantity with up to three decimals.'),
  warrantyDays: z.string().regex(/^\d{1,4}$/, 'Enter a whole number of days.').refine((days) => Number(days) <= 3650, 'Enter at most 3650 days.'),
})
type ProductValues = z.infer<typeof productForm>

function defaults(product?: Product): ProductValues {
  return {
    name: product?.name ?? '', sku: product?.sku ?? '', barcode: product?.barcode ?? '',
    description: product?.description ?? '', categoryId: product?.categoryId ?? '', brandId: product?.brandId ?? '',
    unitId: product?.unitId ?? '', price: product?.price ?? '0.00', cost: product?.cost ?? '0.00',
    reorderLevel: product?.reorderLevel ?? '0',
    warrantyDays: String(product?.warrantyDays ?? 0),
  }
}

export function ProductEditor({ token, scope, productId, editable, back, onDirty, onSaved }: Props & {
  productId?: string; editable: boolean; back: () => void; onDirty: (dirty: boolean) => void; onSaved: (product: Product) => void
}) {
  const product = useQuery({
    queryKey: ['product', scope.business.id, scope.warehouse.id, productId],
    queryFn: ({ signal }) => request<Product>(token, endpoint(scope.business.id, `products/${productId}`), { signal }),
    enabled: !!productId,
  })

  if (productId && product.isPending) return <section className="page"><Skeleton className="table-skeleton" /></section>
  if (productId && product.isError) return <section className="page"><ErrorNotice error={product.error} retry={() => void product.refetch()} /></section>
  return <ProductForm key={productId ?? 'new'} token={token} scope={scope} item={product.data} editable={editable} back={back} onDirty={onDirty} onSaved={onSaved} />
}

function ProductForm({ token, scope, item, editable, back, onDirty, onSaved }: Props & {
  item?: Product; editable: boolean; back: () => void; onDirty: (dirty: boolean) => void; onSaved: (product: Product) => void
}) {
  const [error, setError] = useState<unknown>(null)
  const [archive, setArchive] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [recordVersion, setRecordVersion] = useState(item?.version)
  const catalog = useCatalog(token, scope.business.id)
  const client = useQueryClient()
  const form = useForm<ProductValues>({ resolver: zodResolver(productForm), defaultValues: defaults(item) })
  const { errors, isDirty, isSubmitting } = form.formState
  const canWrite = editable && item?.status !== 'archived'
  const canViewCost = scope.business.permissions.includes('products.cost') || editable
  const { business } = scope
  const electronics = enabledIndustryModules(business).includes('electronics')
  const busy = isSubmitting || archiving

  useEffect(() => { onDirty(isDirty) }, [isDirty, onDirty])

  async function save(values: ProductValues) {
    setError(null)
    const { warrantyDays, ...fields } = values
    const body = {
      ...fields, barcode: fields.barcode || null, description: fields.description || null,
      categoryId: fields.categoryId || null, brandId: fields.brandId || null, unitId: fields.unitId || null,
      ...(electronics ? { warrantyDays: Number(warrantyDays) } : {}),
      ...(item ? { version: recordVersion } : {}),
    }
    try {
      const saved = await request<Product>(token, endpoint(business.id, item ? `products/${item.id}` : 'products'), {
        method: item ? 'PATCH' : 'POST', body: JSON.stringify(body),
      })
      form.reset(defaults(saved))
      setRecordVersion(saved.version)
      onSaved(saved)
      void client.invalidateQueries({ queryKey: ['products', business.id] })
      void client.invalidateQueries({ queryKey: ['product', business.id] })
      void client.invalidateQueries({ queryKey: ['dashboard', business.id] })
    } catch (caught) {
      setError(caught)
    }
  }

  async function archiveProduct() {
    if (!item) return
    setArchiving(true)
    setError(null)
    try {
      const saved = await request<Product>(token, endpoint(business.id, `products/${item.id}`, { version: recordVersion }), { method: 'DELETE' })
      form.reset(defaults(saved))
      setRecordVersion(saved.version)
      setArchive(false)
      onSaved(saved)
      void client.invalidateQueries({ queryKey: ['products', business.id] })
      void client.invalidateQueries({ queryKey: ['product', business.id] })
      void client.invalidateQueries({ queryKey: ['dashboard', business.id] })
    } catch (caught) {
      setError(caught)
      setArchive(false)
    } finally {
      setArchiving(false)
    }
  }

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><Package size={14} /> Products <span>/</span> {item ? item.sku : 'Add product'}</p><h1>{item ? item.name : 'Add product'}</h1><p className="page-subtitle">{item ? 'Product details and pricing' : 'Create a product in your business catalog'}</p></div>
      <div className="page-actions"><button className="button" type="button" onClick={back}><ArrowLeft size={16} /> All products</button></div>
    </div>
    <article className="card editor-card">
      <div className="card-heading"><div><h2>Product information</h2><p>Identification, pricing, and reorder settings</p></div>{item && <Status value={item.status} />}</div>
      {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
      {catalog.isError && <div className="panel-notice"><ErrorNotice error={catalog.error} retry={() => void catalog.refetch()} /></div>}
      <form onSubmit={(event) => void form.handleSubmit(save)(event)}>
        <fieldset className="form-grid editor-form" disabled={!canWrite || busy}>
          <Field label="Product name" error={errors.name?.message}><input {...form.register('name')} required maxLength={120} placeholder="e.g. Whole milk 1 L" /></Field>
          <Field label="SKU" error={errors.sku?.message}><input {...form.register('sku')} required maxLength={64} placeholder="e.g. MLK-001" /></Field>
          <Field label="Barcode" error={errors.barcode?.message}><input {...form.register('barcode')} maxLength={80} placeholder="Scan or enter barcode" /></Field>
          <Field label="Category"><select {...form.register('categoryId')}><option value="">Uncategorized</option>{catalog.data?.categories.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}</select></Field>
          <Field label="Brand"><select {...form.register('brandId')}><option value="">None</option>{catalog.data?.brands.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}</select></Field>
          <Field label="Unit of measure"><select {...form.register('unitId')}><option value="">Default unit</option>{catalog.data?.units.map((value) => <option key={value.id} value={value.id}>{value.name}</option>)}</select></Field>
          <Field label={`Retail price (${business.currency})`} error={errors.price?.message}><input {...form.register('price')} inputMode="decimal" required /></Field>
          {canViewCost && <Field label={`Purchase cost (${business.currency})`} error={errors.cost?.message}><input {...form.register('cost')} inputMode="decimal" required /></Field>}
          <Field label="Reorder level" error={errors.reorderLevel?.message}><input {...form.register('reorderLevel')} inputMode="decimal" required /></Field>
          {electronics && <Field label="Warranty period (days)" error={errors.warrantyDays?.message}>
            <input {...form.register('warrantyDays')} inputMode="numeric" required maxLength={4} />
            <small>Enter 0 for future sales without coverage.</small>
          </Field>}
          <Field label="Description" wide error={errors.description?.message}><textarea {...form.register('description')} rows={3} maxLength={2000} /></Field>
        </fieldset>
        {canWrite && <div className="editor-actions">
          {item && <button className="button button-danger" type="button" disabled={busy} onClick={() => setArchive(true)}><Archive size={16} /> Archive product</button>}
          <button className="button button-primary" type="submit" disabled={busy || !isDirty}>{isSubmitting ? 'Saving…' : 'Save product'}</button>
        </div>}
      </form>
    </article>
    {archive && <Modal title="Archive product" description={`${item?.name} will be hidden from the active catalog.`} onClose={() => { if (!archiving) setArchive(false) }}>
      <div className="modal-actions"><button className="button" type="button" onClick={() => setArchive(false)} disabled={archiving}>Cancel</button><button className="button button-danger-fill" type="button" onClick={() => void archiveProduct()} disabled={archiving}>{archiving ? 'Archiving…' : 'Archive product'}</button></div>
    </Modal>}
  </section>
}
