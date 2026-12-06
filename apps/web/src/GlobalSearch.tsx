import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Package, Search, UserRound } from 'lucide-react'
import { endpoint, request } from './api'
import type { Customer, Page, Product, WorkspaceScope } from './api'
import { availableMenus, customerTab, menu, menuLeaves, productTab } from './navigation'
import type { TabId } from './navigation'
import { Empty, ErrorNotice, Modal } from './ui'

export function GlobalSearch({ token, scope, onClose, onSelect }: {
  token: string; scope: WorkspaceScope; onClose: () => void; onSelect: (tab: TabId, label?: string) => void
}) {
  const [query, setQuery] = useState('')
  const normalized = query.trim()
  const { business, warehouse } = scope
  const products = useQuery({
    queryKey: ['global-products', business.id, warehouse.id, normalized],
    queryFn: ({ signal }) => request<Page<Product>>(token, endpoint(business.id, 'products', {
      q: normalized, limit: 5, page: 1, status: 'active', warehouseId: warehouse.id,
    }), { signal }),
    enabled: normalized.length > 1 && business.permissions.includes('products.read'),
  })
  const customers = useQuery({
    queryKey: ['customers', business.id, 'search', normalized],
    queryFn: ({ signal }) => request<Page<Customer>>(token, endpoint(business.id, 'customers', {
      q: normalized, limit: 5, page: 1, status: 'active',
    }), { signal }),
    enabled: normalized.length > 1 && business.permissions.includes('customers.read'),
  })
  const actions = menuLeaves(availableMenus(menu, business.permissions)).filter((item) => item.label.toLowerCase().includes(normalized.toLowerCase()))
  const select = (tab: TabId, label?: string) => { onSelect(tab, label); onClose() }

  return <Modal title="Search workspace" description="Find products, customers, and available actions." onClose={onClose}>
    <div className="global-search-content">
      <label className="search-control"><Search size={17} /><input type="search" aria-label="Search workspace query" placeholder="Search products, customers, or actions" maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      {products.isError && <ErrorNotice error={products.error} />}
      {customers.isError && <ErrorNotice error={customers.error} />}
      {actions.length > 0 && <div className="search-results"><h3>Actions</h3>
        {actions.map((item) => {
          const Icon = item.icon
          return <button key={item.label} className="result-button" type="button" onClick={() => { if (item.tab) select(item.tab) }}><Icon size={17} />{item.label}<ArrowUpRight size={14} /></button>
        })}
      </div>}
      {!!products.data?.items.length && <div className="search-results"><h3>Products</h3>
        {products.data.items.map((product) => <button key={product.id} className="result-button" type="button" onClick={() => select(productTab(product.id), product.name)}><Package size={17} /><span>{product.name}<small>{product.sku}</small></span><ArrowUpRight size={14} /></button>)}
      </div>}
      {!!customers.data?.items.length && <div className="search-results"><h3>Customers</h3>
        {customers.data.items.map((customer) => <button key={customer.id} className="result-button" type="button"
          onClick={() => select(customerTab(customer.id))}><UserRound size={17} />
          <span>{customer.name}{customer.phone && <small>{customer.phone}</small>}</span><ArrowUpRight size={14} /></button>)}
      </div>}
      {!actions.length && !products.data?.items.length && !customers.data?.items.length &&
        !products.isFetching && !customers.isFetching && !products.isError && !customers.isError &&
        <Empty title="No results" description="Try a name, SKU, barcode, or action." />}
    </div>
  </Modal>
}
