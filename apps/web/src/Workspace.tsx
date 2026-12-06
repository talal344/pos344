import { Suspense, lazy, useCallback, useEffect, useState } from 'react'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { CircleHelp, CircleX, Command, Ellipsis, History, LayoutDashboard, Moon, RefreshCw, Sun, Wifi, WifiOff, X } from 'lucide-react'
import type { Profile, WorkspaceScope } from './api'
import { brandName, businessDate, store, stored, version } from './api'
import { GlobalSearch } from './GlobalSearch'
import { Header, useOnline } from './Header'
import { customerTab, isAllowedTab, menu, menuLeaves, productTab, quickActions, tabLabel } from './navigation'
import type { TabId } from './navigation'
import { SaleQueue, useSaleSync } from './SaleSync'
import { Modal, Skeleton, Wordmark } from './ui'

const Customers = lazy(() => import('./Customers').then((module) => ({ default: module.Customers })))
const CustomerEditor = lazy(() => import('./Customers').then((module) => ({ default: module.CustomerEditor })))
const Dashboard = lazy(() => import('./Dashboard'))
const CatalogSettings = lazy(() => import('./CatalogSettings'))
const Products = lazy(() => import('./Products').then((module) => ({ default: module.Products })))
const ProductEditor = lazy(() => import('./Products').then((module) => ({ default: module.ProductEditor })))
const SaleCheckout = lazy(() => import('./Sales').then((module) => ({ default: module.SaleCheckout })))
const SalesHistory = lazy(() => import('./Sales').then((module) => ({ default: module.SalesHistory })))
const Inventory = lazy(() => import('./Sales').then((module) => ({ default: module.Inventory })))

type Tab = { id: TabId; label?: string; revision?: number }
type Tabs = { open: Tab[]; active: TabId; recent: Tab[] }
type WorkspaceProps = {
  user: Profile; token: string; scope: WorkspaceScope; dark: boolean; toggleTheme: () => void
  setBusiness: (id: string) => void; setBranch: (id: string) => void; setWarehouse: (id: string) => void
  startOnboarding: () => void; signOut: () => void
}

export default function Workspace(props: WorkspaceProps) {
  const { user, token, scope, dark, toggleTheme, setBusiness, setBranch, setWarehouse, startOnboarding, signOut } = props
  const { business, branch, warehouse } = scope
  const permissions = business.permissions
  const initial = (['dashboard', 'products', 'sales', 'sale-new', 'about'] as const).find((id) => isAllowedTab(id, permissions)) ?? 'about'
  const storageKey = `pos-pro:workspace:${user.id}:${business.id}:${branch.id}:${warehouse.id}`
  const [tabs, setTabs] = useState<Tabs>(() => restoreTabs(storageKey, initial, permissions))
  const [dirtyTabs, setDirtyTabs] = useState<Partial<Record<TabId, boolean>>>({})
  const [confirmation, setConfirmation] = useState<null | (() => void)>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [productQuery, setProductQuery] = useState('')
  const online = useOnline()
  const saleSync = useSaleSync()
  const hasUnsaved = Object.values(dirtyTabs).some(Boolean)
  const canReadProducts = permissions.includes('products.read')
  const canWriteProducts = permissions.includes('products.write')
  const canReadSales = permissions.includes('sales.read')

  useEffect(() => { store(storageKey, tabs) }, [storageKey, tabs])

  useEffect(() => {
    if (!hasUnsaved) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', prevent)
    return () => window.removeEventListener('beforeunload', prevent)
  }, [hasUnsaved])

  const openTab = useCallback((id: TabId, label?: string) => {
    if (!isAllowedTab(id, permissions)) return
    setTabs((state) => ({
      open: state.open.some((tab) => tab.id === id) ? state.open : [...state.open, { id, label }],
      active: id,
      recent: state.recent.filter((tab) => tab.id !== id),
    }))
  }, [permissions])

  const flagDirty = useCallback((id: TabId, dirty: boolean) => {
    setDirtyTabs((state) => !!state[id] === dirty ? state : { ...state, [id]: dirty })
  }, [])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchOpen(true)
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey) {
        const item = menuLeaves(menu).find(({ shortcut }) => shortcut === `Alt+${event.key}`)
        if (item?.tab) { event.preventDefault(); openTab(item.tab) }
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [openTab])

  function guarded(action: () => void, dirty = hasUnsaved) {
    if (dirty) setConfirmation(() => action)
    else action()
  }

  function close(ids: TabId[]) {
    if (ids.length === 0) return
    guarded(() => {
      setTabs((state) => {
        const closed = state.open.filter((tab) => ids.includes(tab.id))
        const remaining = state.open.filter((tab) => !ids.includes(tab.id))
        const open = remaining.length ? remaining : [{ id: initial }]
        const active = open.some((tab) => tab.id === state.active) ? state.active : open.at(-1)?.id ?? initial
        const recent = [...closed.reverse(), ...state.recent.filter((tab) => !ids.includes(tab.id))].filter((tab) => !open.some((item) => item.id === tab.id)).slice(0, 8)
        return { open, active, recent }
      })
      setDirtyTabs((state) => Object.fromEntries(Object.entries(state).filter(([id]) => !ids.some((candidate) => candidate === id))))
    }, ids.some((id) => !!dirtyTabs[id]))
  }

  function refresh(id: TabId) {
    guarded(() => {
      flagDirty(id, false)
      setTabs((state) => ({ ...state, open: state.open.map((tab) => tab.id === id ? { ...tab, revision: (tab.revision ?? 0) + 1 } : tab) }))
    }, !!dirtyTabs[id])
  }

  function productSaved(tab: Tab, id: string, name: string) {
    if (tab.id === 'product-new') {
      flagDirty(tab.id, false)
      openTab(productTab(id), name)
      setTabs((state) => ({ ...state, open: state.open.filter((item) => item.id !== tab.id) }))
    } else {
      setTabs((state) => ({ ...state, open: state.open.map((item) => item.id === tab.id ? { ...item, label: name } : item) }))
    }
  }

  function panel(tab: Tab) {
    const id = tab.id
    if (id === 'dashboard') return <Dashboard token={token} scope={scope} canProducts={canReadProducts} canSales={canReadSales} openProducts={() => openTab('products')} openSales={() => openTab('sales')} />
    if (id === 'categories' || id === 'brands' || id === 'units') return <CatalogSettings token={token} businessId={business.id} kind={id} editable={canWriteProducts} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'products') return <Products token={token} scope={scope} query={productQuery} setQuery={setProductQuery} add={canWriteProducts ? () => openTab('product-new') : undefined} edit={(productId) => openTab(productTab(productId))} />
    if (id.startsWith('product:') || id === 'product-new') return <ProductEditor token={token} scope={scope} productId={id.startsWith('product:') ? id.slice(8) : undefined} editable={canWriteProducts} back={() => openTab('products')} onDirty={(dirty) => flagDirty(id, dirty)} onSaved={(product) => productSaved(tab, product.id, product.name)} />
    if (id === 'customers') return <Customers token={token} businessId={business.id} open={(customerId) => openTab(customerTab(customerId))}
      add={permissions.includes('customers.write') ? () => openTab('customer-new') : undefined} />
    if (id.startsWith('customer:') || id === 'customer-new') return <CustomerEditor token={token} scope={scope}
      customerId={id.startsWith('customer:') ? id.slice('customer:'.length) : undefined}
      onDirty={(dirty) => flagDirty(id, dirty)} onSave={(customer) => {
        flagDirty(id, false)
        if (id !== 'customer-new') return
        openTab(customerTab(customer.id))
        setTabs((state) => ({ ...state, open: state.open.filter((item) => item.id !== id) }))
      }} />
    if (id === 'sale-new') return <SaleCheckout token={token} scope={scope} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'sales') return <SalesHistory token={token} scope={scope} />
    if (id === 'stock') return <Inventory token={token} scope={scope} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'appearance') return <section className="page"><div className="page-heading"><div><p className="breadcrumb"><Sun size={14} /> Settings <span>/</span> Appearance</p><h1>Appearance and themes</h1><p className="page-subtitle">Choose how the workspace looks on this device.</p></div></div><article className="card appearance-card">
      <div className="card-heading"><div><h2>Color mode</h2><p>Current theme: {dark ? 'Dark' : 'Light'}</p></div><button type="button" className="button" onClick={toggleTheme}>{dark ? <Sun size={16} /> : <Moon size={16} />}{dark ? 'Use light mode' : 'Use dark mode'}</button></div></article></section>
    return <section className="page"><div className="page-heading"><div><p className="breadcrumb"><CircleHelp size={14} /> Help <span>/</span> About</p><h1>About {brandName}</h1></div></div><article className="card appearance-card">
      <div className="card-heading"><Wordmark /><span className="version-tag">Version {version}</span></div><div className="panel-notice">{brandName} business operations workspace.</div></article></section>
  }

  return <div className="app-shell">
    <a className="skip-link" href="#workspace-content">Skip to workspace</a>
    <Header user={user} scope={scope} dark={dark} online={online} active={tabs.active} openTab={openTab} toggleTheme={toggleTheme} openSearch={() => setSearchOpen(true)}
      setBusiness={(id) => { if (id !== business.id) guarded(() => setBusiness(id)) }}
      setBranch={(id) => { if (id !== branch.id) guarded(() => setBranch(id)) }}
      setWarehouse={(id) => { if (id !== warehouse.id) guarded(() => setWarehouse(id)) }}
      startOnboarding={() => guarded(startOnboarding)} signOut={() => guarded(signOut)} />
    <div className="quickbar" aria-label="Quick actions">
      <span className="quickbar-label"><Command size={14} /> Quick access</span>
      {quickActions.filter((action) => !action.permission || permissions.includes(action.permission)).map((action) => {
        const Icon = action.icon
        return <button className={`quick-action ${action.tab === 'sale-new' ? 'quick-primary' : ''}`} key={action.label} type="button" onClick={() => { if (action.tab) openTab(action.tab) }}><Icon size={15} />{action.label}</button>
      })}
    </div>
    <div className="workspace-tabbar">
      <div className="workspace-tabs" role="tablist" aria-label="Open workspace tabs" onKeyDown={(event) => {
        const active = tabs.open.findIndex((tab) => tab.id === tabs.active)
        const last = tabs.open.length - 1
        const next = event.key === 'ArrowLeft' ? (active + last) % tabs.open.length : event.key === 'ArrowRight' ? (active + 1) % tabs.open.length : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1
        const tab = tabs.open[next]
        if (tab) {
          event.preventDefault()
          openTab(tab.id)
          document.getElementById(`tab-${tab.id}`)?.focus()
        }
      }}>
        {tabs.open.map((tab) => <div className={`workspace-tab ${tab.id === tabs.active ? 'selected' : ''}`} key={tab.id}>
          <button id={`tab-${tab.id}`} role="tab" type="button" aria-selected={tab.id === tabs.active} aria-controls={`panel-${tab.id}`} tabIndex={tab.id === tabs.active ? 0 : -1} onClick={() => openTab(tab.id)}>
            {tab.id === 'dashboard' && <LayoutDashboard size={15} />}{tab.label || tabLabel(tab.id)}{dirtyTabs[tab.id] && <span className="dirty-dot" aria-label="Unsaved changes" />}
          </button>
          {tabs.open.length > 1 && <button className="tab-close" type="button" onClick={() => close([tab.id])} aria-label={`Close ${tab.label || tabLabel(tab.id)} tab`}><X size={13} /></button>}
        </div>)}
      </div>
      <Dropdown.Root>
        <Dropdown.Trigger className="icon-button tab-options" aria-label="Workspace tab options"><Ellipsis size={18} /></Dropdown.Trigger>
        <Dropdown.Portal><Dropdown.Content align="end" sideOffset={7} collisionPadding={10} className="dropdown-panel">
          <Dropdown.Item className="dropdown-item" onSelect={() => refresh(tabs.active)}><RefreshCw size={16} /> Refresh tab</Dropdown.Item>
          <Dropdown.Item className="dropdown-item" disabled={tabs.open.length < 2} onSelect={() => close(tabs.open.filter((tab) => tab.id !== tabs.active).map((tab) => tab.id))}><CircleX size={16} /> Close other tabs</Dropdown.Item>
          <Dropdown.Item className="dropdown-item" onSelect={() => close(tabs.open.map((tab) => tab.id))}><X size={16} /> Close all tabs</Dropdown.Item>
          {!!tabs.recent.length && <><Dropdown.Separator className="dropdown-divider" /><Dropdown.Label className="dropdown-label">Recently closed</Dropdown.Label>
            {tabs.recent.map((tab) => <Dropdown.Item key={tab.id} className="dropdown-item" onSelect={() => openTab(tab.id, tab.label)}><History size={16} /> {tab.label || tabLabel(tab.id)}</Dropdown.Item>)}
          </>}
        </Dropdown.Content></Dropdown.Portal>
      </Dropdown.Root>
    </div>
    <main id="workspace-content" className="workspace-content">
      {tabs.open.filter((tab) => isAllowedTab(tab.id, permissions)).map((tab) => <div key={tab.id} id={`panel-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`} hidden={tab.id !== tabs.active}>
        <Suspense key={tab.revision ?? 0} fallback={<div className="page"><Skeleton className="table-skeleton" /></div>}>{panel(tab)}</Suspense>
      </div>)}
    </main>
    <footer className="statusbar">
      <span className={online ? 'status-online' : 'status-offline'}>{online ? <Wifi size={14} /> : <WifiOff size={14} />}{online ? 'Online' : 'Offline'}</span>
      <span>{branch.name}</span><span className="status-warehouse">{warehouse.name}</span>
      {permissions.includes('sales.write') && <span><button className="sync-status-button" type="button" onClick={() => setQueueOpen(true)}>{saleSync.syncing ? 'Syncing sales…' : saleSync.storageError ? 'Offline storage unavailable' : saleSync.pending || saleSync.review ? `${saleSync.pending} pending · ${saleSync.review} for review` : 'No pending sales'}</button></span>}
      {saleSync.lastAcceptedAt && <span className="status-last-sync">Last sale sync {businessDate(new Date(saleSync.lastAcceptedAt).toISOString(), business.timeZone)}</span>}
      <span className="status-version">v{version}</span>
    </footer>
    <SaleQueue open={queueOpen} onClose={() => setQueueOpen(false)} timeZone={business.timeZone} />
    {searchOpen && <GlobalSearch token={token} scope={scope} onClose={() => setSearchOpen(false)} onSelect={openTab} />}
    {confirmation && <Modal title="Discard unsaved work?" description="This action closes a form or sale cart with changes that haven’t been saved." onClose={() => setConfirmation(null)}>
      <div className="modal-actions"><button className="button" type="button" onClick={() => setConfirmation(null)}>Keep editing</button>
        <button className="button button-danger-fill" type="button" onClick={() => { confirmation(); setConfirmation(null) }}>Discard changes</button></div>
    </Modal>}
  </div>
}

function restoreTabs(key: string, initial: TabId, permissions: readonly string[]): Tabs {
  const candidate = stored<Partial<Tabs>>(key, {})
  const valid = (tab: Tab) => !!tab && typeof tab.id === 'string' && isAllowedTab(tab.id, permissions)
  const open = Array.isArray(candidate.open) ? candidate.open.filter(valid).slice(0, 20) : []
  if (!open.length) open.push({ id: initial })
  const active = open.find((tab) => tab.id === candidate.active)?.id ?? open[0]?.id ?? initial
  const recent = Array.isArray(candidate.recent) ? candidate.recent.filter(valid).slice(0, 8) : []
  return { open, active, recent }
}
