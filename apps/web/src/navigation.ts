import { BadgeHelp, Boxes, CirclePlus, ClipboardList, Layers3, LayoutDashboard, Package, ReceiptText, Ruler, Settings, ShoppingCart, Store, Tags, UserRound, Users, Warehouse } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { CatalogKind } from './api'

export type TabId = CatalogKind | 'customers' | 'customer-new' | `customer:${string}` | 'dashboard' | 'products' | 'product-new' | `product:${string}` | 'sale-new' | 'sales' | 'stock' | 'about' | 'appearance'
export type MenuItem = {
  label: string
  icon: LucideIcon
  tab?: TabId
  permission?: string
  shortcut?: string
  children?: MenuItem[]
}

export const menu: MenuItem[] = [
  { label: 'Dashboard', icon: LayoutDashboard, children: [
    { label: 'Business Overview', icon: LayoutDashboard, tab: 'dashboard', permission: 'dashboard.read', shortcut: 'Alt+1' },
  ] },
  { label: 'Sales', icon: ShoppingCart, children: [
    { label: 'New POS Sale', icon: ShoppingCart, tab: 'sale-new', permission: 'sales.write', shortcut: 'Alt+2' },
    { label: 'Transactions', icon: ReceiptText, children: [
      { label: 'All Sales', icon: ClipboardList, tab: 'sales', permission: 'sales.read' },
    ] },
  ] },
  { label: 'Products', icon: Package, children: [
    { label: 'Product Catalog', icon: Layers3, children: [
      { label: 'All Products', icon: Package, tab: 'products', permission: 'products.read', shortcut: 'Alt+3' },
      { label: 'Add Product', icon: CirclePlus, tab: 'product-new', permission: 'products.write', shortcut: 'Alt+4' },
      { label: 'Categories', icon: Layers3, tab: 'categories', permission: 'products.read' },
      { label: 'Brands', icon: Tags, tab: 'brands', permission: 'products.read' },
      { label: 'Units of Measure', icon: Ruler, tab: 'units', permission: 'products.read' },
    ] },
  ] },
  { label: 'Inventory', icon: Boxes, children: [
    { label: 'Current Stock', icon: Warehouse, tab: 'stock', permission: 'products.read' },
  ] },
  { label: 'Contacts', icon: Users, children: [
    { label: 'Customers', icon: Users, children: [
      { label: 'All Customers', icon: UserRound, tab: 'customers', permission: 'customers.read' },
      { label: 'Add Customer', icon: CirclePlus, tab: 'customer-new', permission: 'customers.write' },
    ] },
  ] },
  { label: 'Settings', icon: Settings, children: [
    { label: 'Appearance and Themes', icon: Settings, tab: 'appearance' },
  ] },
  { label: 'Help', icon: BadgeHelp, children: [
    { label: 'About Software', icon: Store, tab: 'about' },
  ] },
]

export const quickActions: MenuItem[] = [
  { label: 'New sale', icon: ShoppingCart, tab: 'sale-new', permission: 'sales.write' },
  { label: 'Add product', icon: CirclePlus, tab: 'product-new', permission: 'products.write' },
  { label: 'Add customer', icon: UserRound, tab: 'customer-new', permission: 'customers.write' },
  { label: 'Check stock', icon: Boxes, tab: 'stock', permission: 'products.read' },
  { label: 'Sales history', icon: ReceiptText, tab: 'sales', permission: 'sales.read' },
]

const labels: Record<Exclude<TabId, `product:${string}` | `customer:${string}`>, string> = {
  customers: 'Customers', 'customer-new': 'Add Customer',
  categories: 'Categories', brands: 'Brands', units: 'Units of Measure',
  dashboard: 'Dashboard', products: 'Products', 'product-new': 'Add Product',
  'sale-new': 'New POS Sale', sales: 'All Sales', stock: 'Current Stock', about: 'About', appearance: 'Appearance',
}

export const productTab = (id: string): TabId => `product:${id}`
export const customerTab = (id: string): TabId => `customer:${id}`
export function tabLabel(id: TabId) {
  if (id.startsWith('product:')) return 'Product details'
  if (id.startsWith('customer:')) return 'Customer details'
  return labels[id as keyof typeof labels]
}

export function availableMenus(items: MenuItem[], permissions: readonly string[]): MenuItem[] {
  return items.flatMap((item) => {
    if (item.permission && !permissions.includes(item.permission)) return []
    if (!item.children) return [item]
    const children = availableMenus(item.children, permissions)
    return children.length ? [{ ...item, children }] : []
  })
}

export function menuLeaves(items: MenuItem[]): MenuItem[] {
  return items.flatMap((item) => item.children ? menuLeaves(item.children) : [item])
}

export function isAllowedTab(candidate: string, permissions: readonly string[]): candidate is TabId {
  if (candidate.startsWith('customer:')) {
    return /^customer:[0-9a-f-]{36}$/i.test(candidate) && permissions.includes('customers.read')
  }
  if (candidate.startsWith('product:')) {
    return /^product:[0-9a-f-]{36}$/i.test(candidate) && permissions.includes('products.read')
  }
  return menuLeaves(availableMenus(menu, permissions)).some((item) => item.tab === candidate)
}
