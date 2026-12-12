import { BadgeHelp, BadgePercent, Boxes, CirclePlus, ClipboardList, Ellipsis, Layers3, LayoutDashboard, Package, ReceiptText, Ruler, Settings, ShieldCheck, Shirt, ShoppingCart, Store, Tags, TrendingUp, UserRound, Users, Warehouse } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { Business } from './api'
import { enabledIndustryModules } from './industry'

type DynamicTab = `product:${string}` | `customer:${string}` | `table-checkout:${string}`
export type TabId = DynamicTab | keyof typeof destinations
type Destination = keyof typeof destinations
type Rules = {
  permission?: string | readonly string[]
  onlineOnly?: boolean
  industries?: readonly string[]
  entitlement?: 'checkout' | 'offline'
  updates?: boolean
}
type Target = Rules & { label: string; icon: LucideIcon; shortcut?: string }
function target(label: string, icon: LucideIcon, permission?: Rules['permission'], options?: Omit<Target, 'label' | 'icon' | 'permission'>): Target {
  return { label, icon, permission, ...options }
}

export const destinations = {
  dashboard: target('Dashboard', LayoutDashboard, 'dashboard.read', { shortcut: 'Alt+1' }),
  'sale-new': target('New POS Sale', ShoppingCart, 'sales.write', { shortcut: 'Alt+2', entitlement: 'checkout' }),
  'quick-sale': target('Quick Sale', ShoppingCart, 'sales.write', { entitlement: 'checkout' }),
  'held-transactions': target('Held Transactions', ReceiptText, 'sales.write', { onlineOnly: true }),
  quotations: target('Quotations', ReceiptText, ['sales.read', 'sales.write'], { onlineOnly: true }),
  promotions: target('Promotions', BadgePercent, 'promotions.manage', { onlineOnly: true }),
  'discount-report': target('Discount Reports', BadgePercent, 'sales.read', { onlineOnly: true }),
  products: target('Products', Package, 'products.read', { shortcut: 'Alt+3' }),
  'product-new': target('Add Product', CirclePlus, 'products.write', { shortcut: 'Alt+4' }),
  categories: target('Categories', Layers3, 'products.read'),
  brands: target('Brands', Tags, 'products.read'),
  units: target('Units of Measurement', Ruler, 'products.read'),
  'apparel-styles': target('Apparel Styles', Shirt, 'products.read', { onlineOnly: true, industries: ['clothing'] }),
  'product-export': target('Export Products', Package, 'products.read', { onlineOnly: true }),
  'product-import': target('Bulk Import', Package, 'products.write', { onlineOnly: true }),
  'barcode-labels': target('Barcode Label Printing', Tags, 'products.read', { onlineOnly: true }),
  'price-list': target('Price Lists', Tags, 'products.read', { onlineOnly: true }),
  stock: target('Current Stock', Warehouse, 'products.read'),
  'opening-stock': target('Opening Stock', Warehouse, 'inventory.write', { onlineOnly: true }),
  'stock-low': target('Low Stock Alerts', Boxes, 'products.read', { onlineOnly: true }),
  'stock-empty': target('Out of Stock', Boxes, 'products.read', { onlineOnly: true }),
  'stock-transfers': target('Stock Transfers', Warehouse, 'inventory.read'),
  'stock-adjustments': target('Stock Adjustments', Package, 'inventory.read'),
  'stock-counts': target('Stock Counts', ClipboardList, 'inventory.read'),
  'stock-movements': target('Stock Movements', ReceiptText, 'inventory.read'),
  'stock-trace': target('Batches, Expiry and Serials', Tags, 'inventory.read'),
  'stock-expiry': target('Expiry Management', Tags, 'inventory.read', { onlineOnly: true }),
  'stock-expired': target('Expired Stock', Tags, 'inventory.read', { onlineOnly: true }),
  'stock-valuation': target('Stock Valuation', ClipboardList, 'products.cost'),
  'industry-settings': target('Industry Modules', Settings, 'settings.manage', { onlineOnly: true }),
  'business-profile': target('Business Profile', Settings, 'settings.manage', { onlineOnly: true }),
  'receipt-settings': target('Invoice and Receipt Settings', Settings, 'settings.manage', { onlineOnly: true }),
  'payment-methods': target('Payment Methods', Settings, 'settings.manage', { onlineOnly: true }),
  'audit-logs': target('Audit Logs', ShieldCheck, 'settings.manage', { onlineOnly: true }),
  'branch-management': target('Branch Management', Store, 'settings.manage', { onlineOnly: true }),
  'user-management': target('User Management', Users, 'settings.manage', { onlineOnly: true }),
  'roles-permissions': target('Roles and Permissions', ShieldCheck, 'settings.manage', { onlineOnly: true }),
  'warehouse-setup': target('Warehouses', Warehouse, 'settings.manage'),
  suppliers: target('All Suppliers', Users, 'purchases.read'),
  'supplier-new': target('Add Supplier', CirclePlus, 'purchases.write', { onlineOnly: true }),
  'purchase-orders': target('Purchase Orders', ClipboardList, 'purchases.read'),
  'purchase-new': target('New Purchase', CirclePlus, 'purchases.write', { onlineOnly: true }),
  'goods-received': target('Goods Received Notes', Package, 'inventory.read'),
  'supplier-invoices': target('Supplier Invoices', ClipboardList, 'accounting.read'),
  customers: target('Customers', UserRound, 'customers.read'),
  'customer-new': target('Add Customer', CirclePlus, 'customers.write'),
  'customer-receivables': target('Customer Receivables', UserRound, 'accounting.read'),
  'journal-entries': target('Journal Entries', ClipboardList, 'accounting.read', { onlineOnly: true }),
  'general-ledger': target('General Ledger', ReceiptText, 'accounting.read', { onlineOnly: true }),
  cashbook: target('Cashbook', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'bank-reconciliation': target('Bank Reconciliation', ReceiptText, 'accounting.read', { onlineOnly: true }),
  expenses: target('Expense Management', ReceiptText, 'accounting.read', { onlineOnly: true }),
  income: target('Income Management', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'petty-cash': target('Petty Cash', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'customer-ledger': target('Customer Ledger', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'supplier-ledger': target('Supplier Ledger', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'cash-reserve': target('Cash Reserve Reconciliation', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'chart-of-accounts': target('Chart of Accounts', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'financial-statements': target('Financial Statements', ReceiptText, 'accounting.read'),
  'profit-loss': target('Profit and Loss Statement', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'balance-sheet': target('Balance Sheet', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'trial-balance': target('Trial Balance', ClipboardList, 'accounting.read', { onlineOnly: true }),
  'accounting-periods': target('Accounting Periods', Settings, 'accounting.read'),
  sales: target('All Sales', ClipboardList, 'sales.read'),
  'sale-returns': target('Sale Returns', ReceiptText, 'sales.read'),
  'serial-warranties': target('Serial Warranties', ShieldCheck, 'sales.read', { onlineOnly: true, industries: ['electronics'] }),
  'warranty-claims': target('Warranty Claims', ShieldCheck, 'sales.read', { onlineOnly: true, industries: ['electronics'] }),
  'restaurant-production': target('Production Orders', Boxes, 'inventory.read', { onlineOnly: true, industries: ['restaurant'] }),
  'production-wastage': target('Production Wastage', Boxes, 'inventory.read', { onlineOnly: true, industries: ['restaurant'] }),
  'restaurant-recipes': target('Recipes', ClipboardList, 'products.read', { onlineOnly: true, industries: ['restaurant'] }),
  'restaurant-tables': target('Table Orders', ClipboardList, ['sales.read', 'sales.write', 'settings.manage'], { onlineOnly: true, industries: ['restaurant'] }),
  'kitchen-board': target('Kitchen Board', ClipboardList, ['sales.read', 'sales.write', 'settings.manage'], { onlineOnly: true, industries: ['restaurant'] }),
  'cash-registers': target('Cash Registers', ReceiptText, ['cash.register', 'accounting.read']),
  'register-cash-in': target('Cash In', ReceiptText, 'cash.register', { onlineOnly: true }),
  'register-cash-out': target('Cash Out', ReceiptText, 'cash.register', { onlineOnly: true }),
  'register-open': target('Open Register', CirclePlus, 'cash.register', { onlineOnly: true }),
  'register-active': target('Active Sessions', ReceiptText, ['cash.register', 'accounting.read'], { onlineOnly: true }),
  'register-close': target('Close Register', ReceiptText, 'cash.register', { onlineOnly: true }),
  'register-report': target('Daily Closing Report', ReceiptText, ['cash.register', 'accounting.read'], { onlineOnly: true }),
  'sales-forecast': target('Sales Forecast', TrendingUp, 'dashboard.read', { onlineOnly: true }),
  'payment-method-report': target('Payment Method Reports', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-report': target('Sales Report', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-daily': target('Daily Sales', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-monthly': target('Monthly Sales', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-yearly': target('Yearly Sales', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-branch': target('Branch-wise Sales', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-product': target('Product-wise Sales', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-category': target('Category-wise Sales', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-cashier': target('Cashier-wise Sales', ClipboardList, 'sales.read', { onlineOnly: true }),
  'sales-customer': target('Customer-wise Sales', ClipboardList, 'sales.read', { onlineOnly: true }),
  'expense-report': target('Expense Reports', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'income-report': target('Income Reports', ReceiptText, 'accounting.read', { onlineOnly: true }),
  'sales-returns-report': target('Sales Return Reports', ReceiptText, 'sales.read', { onlineOnly: true }),
  'checkout-tax': target('Checkout Tax', ReceiptText, 'settings.manage'),
  'offline-devices': target('Offline Devices', Store, ['sales.write', 'settings.manage'], { onlineOnly: true, entitlement: 'offline' }),
  appearance: target('Appearance', Settings),
  'support-cases': target('Support Cases', ClipboardList, 'settings.manage', { onlineOnly: true }),
  'support-new': target('Submit Support Ticket', CirclePlus, 'settings.manage', { onlineOnly: true }),
  'keyboard-shortcuts': target('Keyboard Shortcuts', BadgeHelp),
  'user-guide': target('User Guide', BadgeHelp),
  'hardware-guide': target('Hardware Setup Guide', Store),
  faq: target('Frequently Asked Questions', BadgeHelp),
  'system-information': target('System Information', Store),
  updates: target('Check for Updates', Store, undefined, { updates: true, onlineOnly: true }),
  about: target('About', Store),
} satisfies Record<string, Target>

type Entry = { label: string; icon: LucideIcon }
export type MenuAction = Entry & { tab: Destination; shortcut?: string; path?: string }
export type MenuItem = MenuAction | (Entry & { children: MenuItem[] })
type CatalogItem = MenuAction | (Entry & { children: CatalogItem[] }) | (Entry & { pending: true })

function action(tab: Destination, label = destinations[tab].label, showShortcut = true): MenuAction {
  const { icon, shortcut } = destinations[tab]
  return { label, icon, tab, shortcut: showShortcut ? shortcut : undefined }
}
const alias = (tab: Destination, label: string) => action(tab, label, false)
const group = (label: string, icon: LucideIcon, children: CatalogItem[]): CatalogItem => ({ label, icon, children })
const pending = (icon: LucideIcon, ...labels: string[]): CatalogItem[] => labels.map((label) => ({ label, icon, pending: true }))

export const catalog: CatalogItem[] = [
  group('Dashboard', LayoutDashboard, [
    action('dashboard', 'Business Overview'), alias('sales-report', 'Sales Dashboard'),
    alias('financial-statements', 'Financial Dashboard'), alias('stock', 'Inventory Dashboard'),
    alias('sales-branch', 'Branch Performance'), alias('cash-registers', 'Cash Register Dashboard'),
    group('Analytics', TrendingUp, [action('sales-forecast'), alias('sales-report', 'Sales Report')]),
  ]),
  group('Sales', ShoppingCart, [
    action('sale-new'), action('quick-sale'), action('promotions'),
    group('Transactions', ReceiptText, [
      action('sales'), alias('sales', 'Sales Invoices'), ...pending(ReceiptText, 'Sales Orders'), action('quotations'),
      ...pending(ReceiptText, 'Proforma Invoices', 'Delivery Notes'),
      alias('customer-receivables', 'Credit Sales'), action('held-transactions'),
      action('sale-returns', 'Sales Returns'), ...pending(ReceiptText, 'Refunds and Exchanges', 'Credit Notes'),
      action('serial-warranties'), action('warranty-claims'), action('restaurant-tables'), action('kitchen-board'), action('restaurant-recipes'),
    ]),
    group('Cash Register', ReceiptText, [
      action('register-open'), action('register-active'), action('register-cash-in'), action('register-cash-out'),
      action('register-close'), action('register-report'), action('cash-registers'),
    ]),
  ]),
  group('Products', Package, [
    group('Product Catalog', Layers3, [
      action('products', 'All Products'), action('product-new'), action('categories'), ...pending(Layers3, 'Subcategories'),
      action('brands'), action('units'), ...pending(Ruler, 'Unit Conversions'),
      ...pending(Tags, 'Product Variants'), action('apparel-styles'), ...pending(Package, 'Product Bundles', 'Product Attributes'),
    ]),
    group('Pricing and Barcodes', Tags, [...pending(Tags, 'Price Management'), action('price-list'), ...pending(Tags, 'Barcode Generator'), action('barcode-labels')]),
    group('Bulk Operations', Package, [action('product-import'), ...pending(Package, 'Bulk Price Update'), action('product-export')]),
  ]),
  group('Inventory', Boxes, [
    action('stock'), action('opening-stock'),
    group('Stock Operations', Boxes, [
      action('restaurant-production'), action('production-wastage'), action('stock-transfers'), action('stock-adjustments'), action('stock-counts', 'Physical Stock Counting'),
      ...pending(ClipboardList, 'Stock Reconciliation'), alias('warehouse-setup', 'Warehouse Management'),
      ...pending(Boxes, 'Damaged Stock'), action('stock-expired'), ...pending(Boxes, 'Lost Stock'),
    ]),
    group('Tracking', Tags, [
      ...pending(Tags, 'Batch Management', 'Serial Number Management'), action('stock-trace'), action('stock-expiry'),
    ]),
    group('Stock Reports', ClipboardList, [
      action('stock-low'), action('stock-valuation', 'Inventory Valuation'),
      action('stock-movements', 'Stock Movement History'), ...pending(TrendingUp, 'Reorder Suggestions'),
    ]),
  ]),
  group('Purchases', ReceiptText, [
    action('purchase-new'), ...pending(ReceiptText, 'All Purchases', 'Purchase Requisitions', 'Purchase Quotations'),
    group('Purchase Documents', ClipboardList, [action('purchase-orders'), action('goods-received'), alias('supplier-invoices', 'Supplier Invoices'),
      ...pending(ReceiptText, 'Purchase Returns', 'Purchase Payments', 'Supplier Credits', 'Purchase History')]),
    alias('suppliers', 'Suppliers'),
  ]),
  group('Contacts', Users, [
    group('Customers', Users, [
      action('customers', 'All Customers'), action('customer-new'), ...pending(Users, 'Customer Groups'), action('customer-ledger'),
      alias('customer-receivables', 'Credit Collection'), ...pending(Users, 'Customer Statements', 'Loyalty Management'),
    ]),
    group('Suppliers', Users, [
      action('suppliers'), action('supplier-new'), action('supplier-ledger'), ...pending(Users, 'Supplier Payments', 'Supplier Statements'),
    ]),
    alias('customer-receivables', 'Outstanding Receivables'), alias('supplier-invoices', 'Outstanding Payables'),
  ]),
  group('Accounts', ReceiptText, [
    action('chart-of-accounts'), action('journal-entries'), action('general-ledger'), action('cashbook'),
    ...pending(ReceiptText, 'Bank Accounts',
      'Bank Transactions'),
    action('income'), action('expenses'),
    group('Receivables', UserRound, [alias('customer-receivables', 'Accounts Receivable'), action('customer-receivables')]),
    group('Payables', ReceiptText, [alias('supplier-invoices', 'Accounts Payable'), action('supplier-invoices')]),
    action('bank-reconciliation'), action('petty-cash'), ...pending(ReceiptText, 'Assets and Liabilities', 'Capital and Equity', 'Loans', 'Opening Balances', 'Financial Year Management'),
    group('Controls', Settings, [action('cash-reserve'), action('accounting-periods', 'Financial Period Closing')]),
    group('Reports', ClipboardList, [action('financial-statements')]),
  ]),
  group('Reports', ClipboardList, [
    group('Sales Reports', TrendingUp, [
      action('sales-daily'), action('sales-monthly'), action('sales-yearly'),
      action('sales-product'), action('sales-category'), action('sales-customer'), action('sales-cashier'),
      action('sales-branch'), ...pending(ClipboardList, 'Hourly Sales'), action('payment-method-report'), action('discount-report'), action('sales-returns-report'),
    ]),
    group('Purchase Reports', ReceiptText, pending(ReceiptText, 'Purchase Summary', 'Supplier-wise Purchases', 'Product-wise Purchases', 'Purchase Returns')),
    group('Inventory Reports', Boxes, [
      alias('stock', 'Stock Summary'), alias('stock-movements', 'Stock Movement'), alias('stock-valuation', 'Stock Valuation'),
      ...pending(Boxes, 'Stock Aging'), alias('stock-low', 'Low Stock'), action('stock-empty'), alias('stock-expiry', 'Expiry Reports'),
      ...pending(Boxes, 'Slow-Moving Products', 'Fast-Moving Products', 'Dead Stock'),
    ]),
    group('Financial Reports', ReceiptText, [
      action('profit-loss'), action('balance-sheet'), action('trial-balance'),
      alias('general-ledger', 'General Ledger'), ...pending(ReceiptText, 'Cash Flow Statement'), action('income-report'), action('expense-report'), ...pending(ReceiptText, 'Tax Reports'),
    ]),
    ...pending(ClipboardList, 'Customer Reports', 'Supplier Reports', 'Employee Reports'), alias('register-report', 'Cash Register Reports'),
    ...pending(ClipboardList, 'Audit Reports'), action('sales-report', 'Custom Reports'), alias('sales-forecast', 'Sales Forecast'),
    ...pending(TrendingUp, 'AI Business Insights'),
  ]),
  group('HR and Employees', Users, pending(Users, 'All Employees', 'Add Employee', 'Departments', 'Designations', 'Attendance',
    'Employee Shifts', 'Payroll', 'Sales Commission', 'Sales Targets', 'Performance Reports', 'Leave Management')),
  group('Administration', ShieldCheck, [
    ...pending(Settings, 'Business Management'), action('branch-management'), alias('warehouse-setup', 'Warehouse Management'),
    action('user-management'), action('roles-permissions'), alias('offline-devices', 'Device Management'),
    ...pending(ShieldCheck, 'Login History'), alias('audit-logs', 'Activity Logs'), action('audit-logs'),
    ...pending(ShieldCheck, 'Subscription Management', 'Software Licensing'), action('industry-settings'),
  ]),
  group('Settings', Settings, [
    ...pending(Settings, 'General Settings'), action('business-profile'),
    ...pending(Settings, 'POS Settings', 'Sales Settings', 'Purchase Settings',
      'Inventory Settings', 'Accounting Settings'),
    group('Checkout', ShoppingCart, [action('checkout-tax'), action('offline-devices')]),
    alias('checkout-tax', 'Tax Settings'),
    ...pending(Settings, 'Currency Settings', 'Language Settings'), action('receipt-settings'),
    ...pending(Settings, 'Printer Settings', 'Barcode Settings',
      'Notification Settings', 'Security Settings', 'Backup and Restore', 'Synchronization Settings', 'Third-Party Integrations'),
    action('payment-methods'),
    action('appearance', 'Appearance and Themes'),
  ]),
  group('Help', BadgeHelp, [
    action('user-guide'), action('keyboard-shortcuts'), action('hardware-guide'), action('faq'),
    group('Support', BadgeHelp, [action('support-cases'), alias('support-cases', 'Contact Support'), action('support-new')]),
    action('updates'), action('about', 'About Software'), action('system-information'),
  ]),
]

export const quickActions = [alias('sale-new', 'New sale'), alias('quick-sale', 'Quick sale'), alias('product-new', 'Add product'),
  alias('customer-new', 'Add customer'), alias('stock', 'Check stock'), alias('sales', 'Sales history')]

export const overflowMenu = (children: MenuItem[]): MenuItem => ({ label: 'More', icon: Ellipsis, children })

export type NavigationAccess = {
  business: Pick<Business, 'permissions' | 'category' | 'modules' | 'checkoutAccess'>
  online: boolean
  offlineOnly?: boolean
  updates?: boolean
}
function allows(rules: Rules, { business, online, offlineOnly, updates }: NavigationAccess) {
  if (rules.onlineOnly && (!online || offlineOnly)) return false
  if (rules.updates && !updates) return false
  if (rules.industries && !rules.industries.some((module) => enabledIndustryModules(business).includes(module))) return false
  const accepted = typeof rules.permission === 'string' ? [rules.permission] : rules.permission
  if (accepted && !accepted.some((value) => business.permissions.includes(value))) return false
  const access = business.checkoutAccess
  if (rules.entitlement === 'offline') return access?.state === 'active' && access.offline
  if (rules.entitlement === 'checkout' && access) return access.state === 'active' && (!offlineOnly || access.offline)
  return true
}

export function availableMenus(items: readonly CatalogItem[], access: NavigationAccess, parent = ''): MenuItem[] {
  const visible: MenuItem[] = []
  for (const item of items) {
    if ('pending' in item) continue
    const path = `${parent}/${item.label}`
    if ('children' in item) {
      const children = availableMenus(item.children, access, path)
      if (children.length) visible.push({ ...item, children })
    } else if (allows(destinations[item.tab], access)) visible.push({ ...item, path })
  }
  return visible
}

export function menuLeaves(items: readonly MenuItem[]): MenuAction[] {
  return items.flatMap((item) => 'children' in item ? menuLeaves(item.children) : [item])
}

export function isSelected(item: MenuItem, active: TabId, path?: string): boolean {
  if ('children' in item) return item.children.some((child) => isSelected(child, active, path))
  if (path) return item.path === path
  return item.tab === active || (item.tab === 'products' && active.startsWith('product:')) ||
    (item.tab === 'customers' && active.startsWith('customer:')) ||
    (item.tab === 'restaurant-tables' && active.startsWith('table-checkout:'))
}

export function isAllowedTab(candidate: string, access: NavigationAccess): candidate is TabId {
  if (Object.hasOwn(destinations, candidate)) return allows(destinations[candidate as Destination], access)
  const match = /^(product|customer|table-checkout):[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.exec(candidate)
  if (match?.[1] === 'product') return allows(destinations.products, access)
  if (match?.[1] === 'customer') return allows(destinations.customers, access)
  return match?.[1] === 'table-checkout' && allows({ permission: 'sales.write', onlineOnly: true, industries: ['restaurant'], entitlement: 'checkout' }, access)
}

export const productTab = (id: string): TabId => `product:${id}`
export const customerTab = (id: string): TabId => `customer:${id}`
export function tabLabel(id: TabId) {
  if (id.startsWith('product:')) return 'Product details'
  if (id.startsWith('customer:')) return 'Customer details'
  if (id.startsWith('table-checkout:')) return 'Table checkout'
  return destinations[id as Destination].label
}

export const tabRoute = (id: TabId) => `/?${new URLSearchParams({ view: id })}`
