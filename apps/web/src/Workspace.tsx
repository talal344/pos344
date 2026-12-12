import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { DesktopUpdates, useDesktopUpdateVersion } from './DesktopUpdates'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { CircleHelp, CircleX, Ellipsis, History, LayoutDashboard, Moon, RefreshCw, Sun, Wifi, WifiOff, X } from 'lucide-react'
import type { Profile, WorkspaceScope } from './api'
import { brandName, businessDate, store, stored, version } from './api'
import { GlobalSearch } from './GlobalSearch'
import { Header, useOnline } from './Header'
import { availableMenus, catalog, customerTab, isAllowedTab, menuLeaves, productTab, tabLabel, tabRoute } from './navigation'
import type { NavigationAccess, TabId } from './navigation'
import { SaleQueue, useSaleSync } from './SaleSync'
import { Sidebar } from './Sidebar'
import { Modal, Skeleton, Wordmark } from './ui'

const WorkspaceHelp = lazy(() => import('./WorkspaceHelp'))
const ProductExport = lazy(() => import('./ProductExport'))
const ProductImport = lazy(() => import('./ProductImport'))
const BarcodeLabels = lazy(() => import('./BarcodeLabels'))
const Customers = lazy(() => import('./Customers').then((module) => ({ default: module.Customers })))
const CustomerEditor = lazy(() => import('./Customers').then((module) => ({ default: module.CustomerEditor })))
const Dashboard = lazy(() => import('./Dashboard'))
const SalesForecast = lazy(() => import('./SalesForecast'))
const PaymentMethodReport = lazy(() => import('./PaymentMethodReport'))
const SalesReport = lazy(() => import('./SalesReport'))
const BreakdownReport = lazy(() => import('./BreakdownReport'))
const SupportCases = lazy(() => import('./SupportCases'))
const CatalogSettings = lazy(() => import('./CatalogSettings'))
const Apparel = lazy(() => import('./Apparel'))
const ElectronicsWarranties = lazy(() => import('./ElectronicsWarranties'))
const WarrantyClaims = lazy(() => import('./WarrantyClaims'))
const RestaurantTables = lazy(() => import('./Restaurant').then((module) => ({ default: module.RestaurantTables })))
const IndustrySettings = lazy(() => import('./IndustrySettings'))
const BusinessProfile = lazy(() => import('./BusinessProfile'))
const ReceiptSettings = lazy(() => import('./ReceiptSettings'))
const PaymentMethods = lazy(() => import('./PaymentMethods'))
const AuditLogs = lazy(() => import('./AuditLogs'))
const BranchManagement = lazy(() => import('./BranchManagement'))
const UserManagement = lazy(() => import('./UserManagement'))
const RolesPermissions = lazy(() => import('./RolesPermissions'))
const RestaurantProduction = lazy(() => import('./RestaurantProduction'))
const RestaurantWastage = lazy(() => import('./ProductionWastage'))
const RestaurantRecipes = lazy(() => import('./RestaurantRecipes'))
const KitchenBoard = lazy(() => import('./Kitchen'))
const RestaurantCheckout = lazy(() => import('./Restaurant').then((module) => ({ default: module.RestaurantCheckout })))
const CheckoutTax = lazy(() => import('./CheckoutTax'))
const Products = lazy(() => import('./Products').then((module) => ({ default: module.Products })))
const ProductEditor = lazy(() => import('./Products').then((module) => ({ default: module.ProductEditor })))
const SaleCheckout = lazy(() => import('./Sales').then((module) => ({ default: module.SaleCheckout })))
const SaleReceiptLookup = lazy(() => import('./Sales').then((module) => ({ default: module.SaleReceiptLookup })))
const SalesHistory = lazy(() => import('./Sales').then((module) => ({ default: module.SalesHistory })))
const HeldTransactions = lazy(() => import('./Sales').then((module) => ({ default: module.HeldTransactions })))
const QuickSale = lazy(() => import('./QuickSale').then((module) => ({ default: module.QuickSale })))
const Promotions = lazy(() => import('./Promotions').then((module) => ({ default: module.Promotions })))
const DiscountReport = lazy(() => import('./Promotions').then((module) => ({ default: module.DiscountReport })))
const Quotations = lazy(() => import('./Quotations').then((module) => ({ default: module.Quotations })))
const SalesOrders = lazy(() => import('./SalesOrders').then((module) => ({ default: module.SalesOrders })))
const Loyalty = lazy(() => import('./Loyalty').then((module) => ({ default: module.Loyalty })))
const SaleReturns = lazy(() => import('./SaleReturns').then((module) => ({ default: module.SaleReturns })))
const Ledger = lazy(() => import('./Ledger'))
const ChartOfAccounts = lazy(() => import('./Accounting').then((module) => ({ default: module.ChartOfAccounts })))
const FinancialStatements = lazy(() => import('./Accounting').then((module) => ({ default: module.FinancialStatements })))
const AccountingPeriods = lazy(() => import('./Accounting').then((module) => ({ default: module.AccountingPeriods })))
const Payables = lazy(() => import('./Payables'))
const CashTransfers = lazy(() => import('./CashTransfers'))
const CashRegisters = lazy(() => import('./CashRegisters'))
const CashReserve = lazy(() => import('./CashReserve'))
const BankReconciliation = lazy(() => import('./BankReconciliation'))
const Expenses = lazy(() => import('./Expenses'))
const Income = lazy(() => import('./Income'))
const PettyCash = lazy(() => import('./PettyCash'))
const ContactLedger = lazy(() => import('./ContactLedger'))
const Receivables = lazy(() => import('./Receivables'))
const OfflineDevices = lazy(() => import('./OfflineDevices'))
const Inventory = lazy(() => import('./Sales').then((module) => ({ default: module.Inventory })))
const Suppliers = lazy(() => import('./Purchasing').then((module) => ({ default: module.Suppliers })))
const PurchaseOrders = lazy(() => import('./Purchasing').then((module) => ({ default: module.PurchaseOrders })))
const InventoryDocuments = lazy(() => import('./InventoryWorkspace').then((module) => ({ default: module.InventoryDocuments })))
const StockMovements = lazy(() => import('./InventoryWorkspace').then((module) => ({ default: module.StockMovements })))
const Traceability = lazy(() => import('./InventoryWorkspace').then((module) => ({ default: module.Traceability })))
const StockValuation = lazy(() => import('./InventoryWorkspace').then((module) => ({ default: module.StockValuation })))
const WarehouseSetup = lazy(() => import('./InventoryWorkspace').then((module) => ({ default: module.WarehouseSetup })))

type Tab = { id: TabId; label?: string; revision?: number }
type Tabs = { open: Tab[]; active: TabId; recent: Tab[] }
type WorkspaceProps = {
  user: Profile; token: string; scope: WorkspaceScope; dark: boolean; toggleTheme: () => void
  setBusiness: (id: string) => void; setBranch: (id: string) => void; setWarehouse: (id: string) => void
  startOnboarding?: () => void; signOut: () => void; offlineOnly?: boolean
}

export default function Workspace(props: WorkspaceProps) {
  const { user, token, scope, dark, toggleTheme, setBusiness, setBranch, setWarehouse, startOnboarding, signOut, offlineOnly } = props
  const { business, branch, warehouse } = scope
  const navigate = useNavigate()
  const permissions = business.permissions
  const online = useOnline()
  const updateVersion = useDesktopUpdateVersion()
  const updateEnabled = !!updateVersion
  const access = useMemo<NavigationAccess>(() => ({ business, online, offlineOnly, updates: updateEnabled }), [business, online, offlineOnly, updateEnabled])
  const menus = useMemo(() => availableMenus(catalog, access), [access])
  const shortcuts = useMemo(() => menuLeaves(menus).filter((item) => item.shortcut), [menus])
  const initial = (['dashboard', 'products', 'sales', 'sale-new', 'about'] as const).find((id) => isAllowedTab(id, access)) ?? 'about'
  const storageKey = `pos-pro:${offlineOnly ? 'offline-workspace' : 'workspace'}:${user.id}:${business.id}:${branch.id}:${warehouse.id}`
  const [tabState, setTabs] = useState<Tabs>(() => restoreTabs(storageKey, initial, access))
  const visibleTabs = tabState.open.filter(({ id }) => isAllowedTab(id, access))
  const mountedTabs = tabState.open.filter(({ id }) => isAllowedTab(id, access) || id === 'sale-new' && permissions.includes('sales.write'))
  const tabs: Tabs = {
    open: visibleTabs.length ? visibleTabs : [{ id: initial }],
    active: visibleTabs.some(({ id }) => id === tabState.active) ? tabState.active : visibleTabs[0]?.id ?? initial,
    recent: tabState.recent.filter(({ id }) => isAllowedTab(id, access)),
  }
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => stored('pos-pro:sidebar-collapsed', false))
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [dirtyTabs, setDirtyTabs] = useState<Partial<Record<TabId, boolean>>>({})
  const [confirmation, setConfirmation] = useState<null | (() => void)>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [syncReceiptId, setSyncReceiptId] = useState<string | null>(null)
  const [productQuery, setProductQuery] = useState('')
  const saleSync = useSaleSync()
  const hasUnsaved = Object.values(dirtyTabs).some(Boolean)
  const canReadProducts = permissions.includes('products.read')
  const canWriteProducts = permissions.includes('products.write')
  const canReadSales = permissions.includes('sales.read')
  const canWriteSales = permissions.includes('sales.write')

  useEffect(() => { store(storageKey, tabState) }, [storageKey, tabState])
  useEffect(() => { store('pos-pro:sidebar-collapsed', sidebarCollapsed) }, [sidebarCollapsed])
  useEffect(() => {
    const view = new URLSearchParams(window.location.search).get('view')
    if (view && view !== tabs.active) navigate(tabRoute(tabs.active), { replace: true })
  }, [navigate, tabs.active])

  const selectMenu = (id: TabId) => {
    if (!isAllowedTab(id, access)) return
    openTab(id)
    navigate(tabRoute(id), { replace: true })
  }

  useEffect(() => {
    if (!hasUnsaved) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', prevent)
    return () => window.removeEventListener('beforeunload', prevent)
  }, [hasUnsaved])

  const openTab = useCallback((id: TabId, label?: string) => {
    if (!isAllowedTab(id, access)) return
    setTabs((state) => ({
      open: state.open.some((tab) => tab.id === id) ? state.open : [...state.open, { id, label }],
      active: id,
      recent: state.recent.filter((tab) => tab.id !== id),
    }))
  }, [access])

  const flagDirty = useCallback((id: TabId, dirty: boolean) => {
    setDirtyTabs((state) => !!state[id] === dirty ? state : { ...state, [id]: dirty })
  }, [])

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (!offlineOnly) setSearchOpen(true)
      }
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const item = shortcuts.find(({ shortcut }) => shortcut === `Alt+${event.code.startsWith('Digit') ? event.code.slice(5) : event.key}`)
        if (item?.tab) { event.preventDefault(); openTab(item.tab) }
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [offlineOnly, openTab, shortcuts])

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

  function refresh(id: TabId, activate = false) {
    guarded(() => {
      flagDirty(id, false)
      setTabs((state) => ({ ...state, active: activate ? id : state.active,
        open: state.open.map((tab) => tab.id === id ? { ...tab, revision: (tab.revision ?? 0) + 1 } : tab) }))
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
    if (id === 'dashboard') return <Dashboard token={token} scope={scope} canProducts={canReadProducts} canSales={canReadSales} openProducts={() => openTab('products')} openSales={() => openTab('sales')}
      quickActions={([
        ['quick-sale', 'Quick Sale', 'Fast cash checkout'], ['sale-new', 'New Sale', 'Full checkout'],
        ['products', 'Products', 'Catalog and stock'], ['customer-new', 'Add Customer', 'New customer record'],
        ['sales', 'Sales History', 'Invoices and returns'],
      ] as const).filter(([tab]) => isAllowedTab(tab, access))
        .map(([tab, label, hint]) => ({ id: tab, label, hint, onClick: () => openTab(tab) }))} />
    if (id === 'sales-forecast') return <SalesForecast token={token} scope={scope} online={online} />
    if (id === 'payment-method-report') return <PaymentMethodReport token={token} scope={scope} online={online} />
    if (id === 'sales-report' || id === 'sales-daily' || id === 'sales-monthly' || id === 'sales-yearly' || id === 'sales-branch' || id === 'sales-returns-report')
      return <SalesReport token={token} scope={scope} online={online} view={id} />
    if (id === 'sales-product' || id === 'sales-category' || id === 'sales-cashier' || id === 'sales-customer' || id === 'expense-report' || id === 'income-report')
      return <BreakdownReport token={token} scope={scope} online={online} view={id} />
    if (id === 'categories' || id === 'brands' || id === 'units') return <CatalogSettings token={token} businessId={business.id} kind={id} editable={canWriteProducts} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'product-export') return <ProductExport token={token} scope={scope} />
    if (id === 'product-import') return <ProductImport token={token} scope={scope} />
    if (id === 'barcode-labels' || id === 'price-list') return <BarcodeLabels token={token} scope={scope} view={id} />
    if (id === 'products') return <Products token={token} scope={scope} query={productQuery} setQuery={setProductQuery} add={canWriteProducts ? () => openTab('product-new') : undefined} edit={(productId) => openTab(productTab(productId))} />
    if (id === 'apparel-styles') return <Apparel token={token} scope={scope} openProduct={(productId) => openTab(productTab(productId))} />
    if (id === 'serial-warranties') return <ElectronicsWarranties token={token} scope={scope} openClaims={() => openTab('warranty-claims')} />
    if (id === 'warranty-claims') return <WarrantyClaims token={token} scope={scope} />
    if (id === 'industry-settings') return <IndustrySettings token={token} business={business} />
    if (id === 'business-profile') return <BusinessProfile token={token} business={business} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'receipt-settings') return <ReceiptSettings token={token} business={business} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'payment-methods') return <PaymentMethods token={token} business={business} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'audit-logs') return <AuditLogs token={token} business={business} />
    if (id === 'branch-management') return <BranchManagement token={token} business={business} />
    if (id === 'user-management') return <UserManagement token={token} business={business} />
    if (id === 'roles-permissions') return <RolesPermissions token={token} business={business} />
    if (id === 'restaurant-production') return <RestaurantProduction token={token} scope={scope} />
    if (id === 'production-wastage') return <RestaurantWastage token={token} scope={scope} />
    if (id === 'restaurant-recipes') return <RestaurantRecipes token={token} scope={scope} />
    if (id === 'kitchen-board') return <KitchenBoard token={token} scope={scope} online={online} />
    if (id === 'restaurant-tables') return <RestaurantTables token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)}
      checkout={(order, table) => {
        const target: TabId = `table-checkout:${order}`
        if (tabs.open.some(({ id }) => id === target)) refresh(target, true)
        else openTab(target, `Checkout · ${table}`)
      }} />
    if (id.startsWith('table-checkout:')) return <RestaurantCheckout token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)}
      id={id.slice('table-checkout:'.length)} />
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
    if (id === 'sale-new') return <SaleCheckout token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'quick-sale') return <QuickSale token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'sales') return <SalesHistory token={token} scope={scope} />
    if (id === 'held-transactions') return <HeldTransactions token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'promotions') return <Promotions token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'discount-report') return <DiscountReport token={token} scope={scope} online={online} />
    if (id === 'quotations') return <Quotations token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'sales-orders') return <SalesOrders token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'loyalty') return <Loyalty token={token} scope={scope} online={online} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'sale-returns') return <SaleReturns token={token} scope={scope} />
    if (id === 'journal-entries' || id === 'general-ledger' || id === 'cashbook') return <Ledger token={token} business={business} view={id} />
    if (id === 'chart-of-accounts') return <ChartOfAccounts token={token} business={business} />
    if (id === 'financial-statements' || id === 'profit-loss' || id === 'balance-sheet' || id === 'trial-balance')
      return <FinancialStatements token={token} business={business} view={id} />
    if (id === 'accounting-periods') return <AccountingPeriods token={token} business={business} />
    if (id === 'bank-reconciliation') return <BankReconciliation token={token} business={business} />
    if (id === 'expenses') return <Expenses token={token} business={business} />
    if (id === 'income') return <Income token={token} business={business} />
    if (id === 'petty-cash') return <PettyCash token={token} business={business} />
    if (id === 'customer-ledger') return <ContactLedger token={token} business={business} kind="customer" />
    if (id === 'supplier-ledger') return <ContactLedger token={token} business={business} kind="supplier" />
    if (id === 'cash-reserve') return <CashReserve key={branch.id} token={token} scope={scope} />
    if (id === 'supplier-invoices') return <Payables token={token} business={business} />
    if (id === 'register-cash-in' || id === 'register-cash-out')
      return <CashTransfers token={token} scope={scope} userId={user.id} direction={id === 'register-cash-in' ? 'in' : 'out'} />
    if (id === 'cash-registers' || id === 'register-open' || id === 'register-close' || id === 'register-active' || id === 'register-report')
      return <CashRegisters token={token} scope={scope} userId={user.id} view={id} />
    if (id === 'customer-receivables') return <Receivables token={token} business={business} />
    if (id === 'offline-devices' && !offlineOnly) return <OfflineDevices token={token} scope={scope} userId={user.id} />
    if (id === 'checkout-tax') return <CheckoutTax token={token} business={business} userId={user.id} onDirty={(dirty) => flagDirty(id, dirty)} />
    if (id === 'support-cases' || id === 'support-new') return <SupportCases token={token} businessId={business.id} timeZone={business.timeZone} startNew={id === 'support-new'} />
    if (id === 'stock' || id === 'opening-stock' || id === 'stock-low' || id === 'stock-empty') return <Inventory token={token} scope={scope} view={id} onDirty={(dirty) => flagDirty(id, dirty)} />
    const inventory = { token, business, warehouse, onDirty: (dirty: boolean) => flagDirty(id, dirty) }
    if (id === 'suppliers' || id === 'supplier-new') return <Suppliers {...inventory} startNew={id === 'supplier-new'} />
    if (id === 'purchase-orders' || id === 'purchase-new') return <PurchaseOrders {...inventory} startNew={id === 'purchase-new'} />
    if (id === 'goods-received') return <InventoryDocuments {...inventory} kind="purchase" />
    if (id === 'stock-transfers') return <InventoryDocuments {...inventory} kind="transfer" />
    if (id === 'stock-adjustments') return <InventoryDocuments {...inventory} kind="adjustment" />
    if (id === 'stock-counts') return <InventoryDocuments {...inventory} kind="count" />
    if (id === 'stock-movements') return <StockMovements {...inventory} />
    if (id === 'stock-trace' || id === 'stock-expiry' || id === 'stock-expired') return <Traceability {...inventory} view={id} />
    if (id === 'stock-valuation') return <StockValuation {...inventory} />
    if (id === 'warehouse-setup') return <WarehouseSetup {...inventory} userId={user.id} />
    if (id === 'appearance') return <section className="page"><div className="page-heading"><div><p className="breadcrumb"><Sun size={14} /> Settings <span>/</span> Appearance</p><h1>Appearance and themes</h1><p className="page-subtitle">Choose how the workspace looks on this device.</p></div></div><article className="card appearance-card">
      <div className="card-heading"><div><h2>Color mode</h2><p>Current theme: {dark ? 'Dark' : 'Light'}</p></div><button type="button" className="button" onClick={toggleTheme}>{dark ? <Sun size={16} /> : <Moon size={16} />}{dark ? 'Use light mode' : 'Use dark mode'}</button></div><label className="menu-setting"><input type="checkbox" checked={sidebarCollapsed} onChange={(event) => setSidebarCollapsed(event.target.checked)} /> Collapse sidebar to icons</label></article></section>
    if (id === 'updates') return <section className="page"><div className="page-heading"><h1>Check for updates</h1></div><article className="card"><DesktopUpdates hasUnsaved={hasUnsaved} version={updateVersion} /></article></section>
    if (id === 'user-guide' || id === 'hardware-guide' || id === 'keyboard-shortcuts' || id === 'faq' || id === 'system-information')
      return <WorkspaceHelp view={id} scope={scope} online={online} shortcuts={shortcuts} />
    return <section className="page"><div className="page-heading"><div><p className="breadcrumb"><CircleHelp size={14} /> Help <span>/</span> About</p><h1>About {brandName}</h1></div></div><article className="card appearance-card">
      <div className="card-heading"><Wordmark /><span className="version-tag">Version {version}</span></div><div className="panel-notice">{brandName} business operations workspace.</div>
      <DesktopUpdates hasUnsaved={hasUnsaved} version={updateVersion} /></article></section>
  }

  return <div className={`app-shell workspace-shell${sidebarCollapsed ? ' shell-collapsed' : ''}`}>
    <a className="skip-link" href="#workspace-content">Skip to workspace</a>
    <Sidebar user={user} scope={scope} online={online} active={tabs.active} menus={menus}
      collapsed={sidebarCollapsed} drawerOpen={drawerOpen}
      toggleCollapsed={() => setSidebarCollapsed((value) => !value)}
      closeDrawer={() => setDrawerOpen(false)} openTab={selectMenu} />
    <div className="shell-main">
    <Header user={user} scope={scope} dark={dark} online={online} offlineOnly={offlineOnly} active={tabs.active} toggleTheme={toggleTheme}
      openMenu={() => setDrawerOpen(true)}
      openSearch={offlineOnly ? undefined : () => setSearchOpen(true)}
      setBusiness={(id) => { if (id !== business.id) guarded(() => setBusiness(id)) }}
      setBranch={(id) => { if (id !== branch.id) guarded(() => setBranch(id)) }}
      setWarehouse={(id) => { if (id !== warehouse.id) guarded(() => setWarehouse(id)) }}
      startOnboarding={startOnboarding ? () => guarded(startOnboarding) : undefined}
      openPlatform={user.platformAdministrator && online && !offlineOnly ? () => guarded(() => navigate('/admin')) : undefined}
      signOut={() => guarded(signOut)} />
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
      {(mountedTabs.some(({ id }) => id === tabs.active) ? mountedTabs : [...mountedTabs, { id: tabs.active }]).map((tab) => <div key={tab.id} id={`panel-${tab.id}`} role="tabpanel" aria-labelledby={`tab-${tab.id}`} hidden={tab.id !== tabs.active}>
        <Suspense key={tab.revision ?? 0} fallback={<div className="page"><Skeleton className="table-skeleton" /></div>}>{panel(tab)}</Suspense>
      </div>)}
    </main>
    <footer className="statusbar">
      <span className={online ? 'status-online' : 'status-offline'}>{online ? <Wifi size={14} /> : <WifiOff size={14} />}{online ? 'Online' : 'Offline'}</span>
      <span>{branch.name}</span><span className="status-warehouse">{warehouse.name}</span>
      {canWriteSales && <span><button className="sync-status-button" type="button" onClick={() => setQueueOpen(true)}>{saleSync.syncing ? 'Syncing sales…' : saleSync.storageError ? 'Offline storage unavailable' : saleSync.pending || saleSync.review ? `${saleSync.pending} pending · ${saleSync.review} for review` : 'No pending sales'}</button></span>}
      {saleSync.lastAcceptedAt && <span className="status-last-sync">Last sale sync {businessDate(new Date(saleSync.lastAcceptedAt).toISOString(), business.timeZone)}</span>}
      <span className="status-version">v{version}</span>
    </footer>
    </div>
    {canWriteSales && queueOpen && <SaleQueue onClose={() => setQueueOpen(false)} timeZone={business.timeZone} online={online}
      onReceipt={canReadSales ? (id) => { setQueueOpen(false); setSyncReceiptId(id) } : undefined} />}
    {canReadSales && syncReceiptId && <Suspense fallback={null}>
      <SaleReceiptLookup token={token} scope={scope} saleId={syncReceiptId} onClose={() => setSyncReceiptId(null)} />
    </Suspense>}
    {searchOpen && <GlobalSearch token={token} scope={scope} menus={menus} onClose={() => setSearchOpen(false)} onSelect={openTab} />}
    {confirmation && <Modal title="Discard unsaved work?" description="This action closes a form or sale cart with changes that haven’t been saved." onClose={() => setConfirmation(null)}>
      <div className="modal-actions"><button className="button" type="button" onClick={() => setConfirmation(null)}>Keep editing</button>
        <button className="button button-danger-fill" type="button" onClick={() => { confirmation(); setConfirmation(null) }}>Discard changes</button></div>
    </Modal>}
  </div>
}

function restoreTabs(key: string, initial: TabId, access: NavigationAccess): Tabs {
  const candidate = stored<Partial<Tabs>>(key, {})
  const valid = (tab: Tab) => !!tab && typeof tab.id === 'string' && isAllowedTab(tab.id, access)
  const open = Array.isArray(candidate.open) ? candidate.open.filter(valid).slice(0, 20) : []
  const requested = new URLSearchParams(window.location.search).get('view')
  if (requested && isAllowedTab(requested, access) && !open.some(({ id }) => id === requested)) open.push({ id: requested })
  if (!open.length) open.push({ id: initial })
  const view = requested ?? candidate.active
  const active = open.find((tab) => tab.id === view)?.id ?? open[0]?.id ?? initial
  const recent = Array.isArray(candidate.recent) ? candidate.recent.filter(valid).slice(0, 8) : []
  return { open, active, recent }
}
