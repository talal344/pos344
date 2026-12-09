import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Download, Package } from 'lucide-react'
import { endpoint, localDay, request, type WorkspaceScope } from './api'
import { downloadCsv } from './csv'
import { ErrorNotice, Field } from './ui'

type Filter = 'active' | 'archived' | 'all'
type ProductRow = { name: string; sku: string; barcode: string | null; price: string; status: string }

export default function ProductExport({ token, scope: { business } }: { token: string; scope: WorkspaceScope }) {
  const [status, setStatus] = useState<Filter>('active')
  const save = useMutation({
    mutationFn: (filter: Filter) => request<ProductRow[]>(token, endpoint(business.id, 'products/export', { status: filter })),
    onSuccess: (products, filter) => downloadCsv(`products-${filter}-${localDay(business.timeZone)}.csv`, [
      ['Name', 'SKU', 'Barcode', `Retail price (${business.currency})`, 'Status'],
      ...products.map((product) => [product.name, product.sku, product.barcode ?? '', product.price, product.status]),
    ]),
  })
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Package size={14} /> Products</p><h1>Export products</h1></div></div>
    <article className="card appearance-card">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); save.mutate(status) }}>
        <Field label="Product status"><select value={status} onChange={(event) => { setStatus(event.target.value as Filter); save.reset() }} disabled={save.isPending}>
          <option value="active">Active</option><option value="archived">Archived</option><option value="all">All products</option>
        </select></Field>
        <button type="submit" className="button button-primary" disabled={save.isPending}><Download size={16} />{save.isPending ? 'Preparing…' : 'Download CSV'}</button>
      </form>
      {save.isSuccess && <p role="status">{save.data.length} products exported.</p>}
      {save.isError && <ErrorNotice error={save.error} />}
    </article>
  </section>
}
