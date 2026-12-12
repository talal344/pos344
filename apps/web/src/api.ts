import { createClient } from '@supabase/supabase-js'
import type { OfflineProof } from '@pos-pro/sync-engine'
import { androidAuthPath, androidAuthStorage, isAndroidApp } from './android'

export const brandName = __BRAND_NAME__
export const version = __APP_VERSION__

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'])
export const localUsernameLogin = import.meta.env.DEV && Boolean(supabaseUrl &&
  loopbackHosts.has(window.location.hostname) && loopbackHosts.has(new URL(supabaseUrl).hostname))
export const auth = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey, {
  auth: { flowType: 'pkce', detectSessionInUrl: !isAndroidApp && window.location.pathname !== androidAuthPath,
    ...(isAndroidApp ? { storage: androidAuthStorage } : {}) },
}) : null
const apiUrl = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace(/\/$/, '')
export const apiScope = new URL(apiUrl, window.location.href).href.replace(/\/$/, '')

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message)
    this.name = 'ApiError'
  }
}

export async function request<T>(token: string, path: string, options: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(apiUrl + path, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ApiError('The business server is unreachable. Check your connection and try again.', 0, 'NETWORK_ERROR')
  }
  const result = await response.json().catch(() => null)
  if (!response.ok) {
    const issue = result?.error?.details?.[0]?.message
    const message = typeof issue === 'string' ? issue : result?.error?.message
    throw new ApiError(message || 'The server could not complete this request.', response.status, result?.error?.code || 'REQUEST_FAILED')
  }
  if (!result || !('data' in result)) throw new ApiError('The business server returned an invalid response.', response.status, 'INVALID_RESPONSE')
  return result.data as T
}

export function endpoint(businessId: string, resource: string, filters: Record<string, string | number | undefined> = {}) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  const query = params.toString()
  return `/businesses/${encodeURIComponent(businessId)}/${resource}${query ? `?${query}` : ''}`
}

export type Warehouse = { id: string; name: string; code: string }
export type Branch = { id: string; name: string; code: string; warehouses: Warehouse[] }

export type Business = {
  id: string
  name: string
  category: string
  modules?: string[]
  country: string
  currency: string
  timeZone: string
  taxRateBps: number
  address?: string | null
  phone?: string | null
  email?: string | null
  taxNumber?: string | null
  receiptHeader?: string | null
  receiptFooter?: string | null
  receiptShowContact?: boolean
  receiptPaperWidth?: number
  paymentMethods?: string[]
  checkoutAccess?: { state: 'active' | 'paused' | 'expired'; offline: boolean }
  role: string
  permissions: string[]
  branches: Branch[]
}

export type Profile = { id: string; email: string; fullName: string | null; businesses: Business[]; platformAdministrator?: boolean }
export type WorkspaceScope = { business: Business; branch: Branch; warehouse: Warehouse }

export type Product = {
  id: string
  name: string
  sku: string
  barcode: string | null
  description: string | null
  categoryId: string | null
  brandId: string | null
  unitId: string | null
  price: string
  cost: string | null
  stock: string | null
  sellableStock?: string
  recipe?: boolean
  reorderLevel: string
  warrantyDays?: number
  status: 'active' | 'archived'
  version: number
  createdAt: string
  updatedAt: string
}

export type CatalogKind = 'categories' | 'brands' | 'units'
export type CatalogEntry = { id: string; name: string; version: number; abbreviation?: string }
export type Catalog = Record<CatalogKind, CatalogEntry[]>
export type Page<T> = { items: T[]; total: number; page: number; limit: number }

export type Customer = {
  id: string
  name: string
  phone: string | null
  email: string | null
  address: string | null
  taxNumber: string | null
  notes: string | null
  status: 'active' | 'archived'
  version: number
}

export type Sale = {
  id: string
  number: string
  total: string
  currency?: string
  customerId?: string | null
  customerName?: string | null
  returnId?: string | null
  status: string
  createdAt: string
}

export const paymentLabels = { cash: 'Cash', card: 'Card', bank_transfer: 'Bank transfer', on_account: 'On account' } as const
export type PaymentMethod = keyof typeof paymentLabels
export type SalePayment =
  | { method: 'cash' | 'on_account'; amount: string; reference?: never }
  | { method: 'card' | 'bank_transfer'; amount: string; reference: string }

export type SaleDetail = Sale & {
  subtotal: string
  discount: string
  promotionDiscount?: string
  promotions?: Array<{ promotionId: string; name: string; discount: string }>
  tax: string
  taxRateBps: number
  items: Array<{ productId: string; name: string; sku: string; quantity: string; unitPrice: string; total: string }>
  payments: SalePayment[]
  payment?: SalePayment
  tracking?: Array<{ productId: string; kind: 'batch' | 'serial'; code: string; quantity: string; batch: string | null }>
}

export type SalePaymentInput =
  | { payment: SalePayment; payments?: never }
  | { payments: SalePayment[]; payment?: never }

export type SaleWrite = {
  clientId: string
  branchId: string
  warehouseId: string
  customerId?: string
  discount?: string
  promotionDiscount?: string
  taxRateBps?: number
  quotationId?: string
  offline?: OfflineProof
  items: Array<{ productId: string; quantity: string; unitPrice: string }>
} & SalePaymentInput

export function salePayments(sale: { payments?: SalePayment[]; payment?: SalePayment }): SalePayment[] {
  return sale.payments ?? (sale.payment ? [sale.payment] : [])
}

export type DashboardData = {
  metrics: { revenue: string; salesCount: number; averageSale: string; productsCount: number; lowStockCount: number }
  dailySales: Array<{ date: string; revenue: string; salesCount: number }>
  recentSales: Sale[]
  lowStock: Array<{ id: string; name: string; sku: string; stock: string; reorderLevel: string }>
}

export type SalesForecastData = {
  status: 'estimate' | 'insufficient_history'
  horizon: number
  hasFullWindow: boolean
  minimumSalesDays: number
  salesDays: number
  history: DashboardData['dailySales']
  estimates: Array<{ date: string; revenue: string }>
  estimatedTotal: string | null
}

export function money(value: string | number, currency: string) {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 })
  if (typeof value === 'number') return format.format(value)
  const amount = /^(-?)([0-9]+)(?:\.([0-9]{1,2}))?$/.exec(value)
  if (!amount) return format.format(Number(value))
  const [, sign, whole = '0', cents = ''] = amount
  const units = BigInt(whole)
  const integer = sign === '-' ? (units === 0n ? -0 : -units) : units
  return format.formatToParts(integer)
    .map((part) => part.type === 'fraction' ? cents.padEnd(2, '0') : part.value)
    .join('')
}

export function quantity(value: string | number) {
  return new Intl.NumberFormat('en', { maximumFractionDigits: 3 }).format(Number(value))
}

export function businessDate(value: string, timeZone: string) {
  return new Intl.DateTimeFormat('en', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

export function localDay(timeZone: string) {
  const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts()
  return ['year', 'month', 'day'].map((part) => parts.find(({ type }) => type === part)?.value).join('-')
}

export function calendarDay(value: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en', { timeZone: 'UTC', ...options }).format(new Date(`${value.slice(0, 10)}T00:00:00Z`))
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

export function stored<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? fallback : JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // The session stays usable if browser storage is disabled.
  }
}

/** Contact lines printed on receipts when the business enables them in Receipt Settings. */
export function receiptContactLines(business: Business): string[] {
  if (!business.receiptShowContact) return []
  return [
    business.address,
    [business.phone, business.email].filter(Boolean).join(' · ') || null,
    business.taxNumber ? `Tax No: ${business.taxNumber}` : null,
  ].filter((line): line is string => !!line)
}
