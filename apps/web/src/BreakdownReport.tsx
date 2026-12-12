import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Download } from 'lucide-react'
import { endpoint, localDay, money, quantity, request, type WorkspaceScope } from './api'
import { downloadCsv } from './csv'
import { ReportFilters, type ReportRange } from './ReportFilters'
import { Empty, ErrorNotice, Skeleton } from './ui'

type BreakdownTotals = { quantitySold: string; quantityReturned: string; quantityNet: string; sales: string; returns: string; net: string }
type BreakdownItem = BreakdownTotals & { key: string; label: string; sku?: string }
type CashierTotals = { saleCount: number; returnCount: number; sales: string; returns: string; discount: string; netRevenue: string; tax: string; total: string }
type CashierItem = CashierTotals & { key: string; label: string }
type ExpenseTotals = { entryCount: number; expenses: string; reversals: string; net: string }
type ExpenseItem = ExpenseTotals & { accountCode: string; accountName: string }
type IncomeTotals = { entryCount: number; income: string; reversals: string; net: string }
type IncomeItem = IncomeTotals & { accountCode: string; accountName: string }

const views = {
  'sales-product': { heading: 'Product-wise sales', path: 'reports/sales-by-product', label: 'Product',
    subtitle: 'Line totals before discount and tax · Returns use their posting date', empty: 'No posted sales or returns in this period' },
  'sales-category': { heading: 'Category-wise sales', path: 'reports/sales-by-category', label: 'Category',
    subtitle: 'Line totals before discount and tax · Returns use their posting date', empty: 'No posted sales or returns in this period' },
  'sales-cashier': { heading: 'Cashier-wise sales', path: 'reports/sales-by-cashier', label: 'Cashier',
    subtitle: 'Returns are attributed to the cashier who made the sale', empty: 'No posted sales or returns in this period' },
  'sales-customer': { heading: 'Customer-wise sales', path: 'reports/sales-by-customer', label: 'Customer',
    subtitle: 'Walk-in sales grouped separately · Returns follow the original sale', empty: 'No posted sales or returns in this period' },
  'expense-report': { heading: 'Expense reports', path: 'reports/expenses', label: 'Expense account',
    subtitle: 'Reversals subtract from recorded expenses', empty: 'No recorded expenses in this period' },
  'income-report': { heading: 'Income reports', path: 'reports/income', label: 'Income account',
    subtitle: 'Reversals subtract from recorded income', empty: 'No recorded income in this period' },
} as const
export type BreakdownView = keyof typeof views

type Column = { heading: string; numeric: boolean; value: (row: never) => string; display: (row: never, currency: string) => string }
const qty = (heading: string, key: string): Column => ({
  heading, numeric: true,
  value: (row) => String(row[key as keyof never]),
  display: (row) => quantity(String(row[key as keyof never])),
})
const amt = (heading: string, key: string): Column => ({
  heading, numeric: true,
  value: (row) => String(row[key as keyof never]),
  display: (row, currency) => money(String(row[key as keyof never]), currency),
})

const columns: Record<BreakdownView, Column[]> = {
  'sales-product': [qty('Qty sold', 'quantitySold'), qty('Qty returned', 'quantityReturned'), qty('Net qty', 'quantityNet'),
    amt('Sales', 'sales'), amt('Returns', 'returns'), amt('Net', 'net')],
  'sales-category': [qty('Qty sold', 'quantitySold'), qty('Qty returned', 'quantityReturned'), qty('Net qty', 'quantityNet'),
    amt('Sales', 'sales'), amt('Returns', 'returns'), amt('Net', 'net')],
  'sales-cashier': [qty('Sales', 'saleCount'), qty('Returns', 'returnCount'),
    amt('Sales before tax', 'sales'), amt('Returns before tax', 'returns'), amt('Net discounts', 'discount'),
    amt('Net revenue', 'netRevenue'), amt('Net tax', 'tax'), amt('Net total', 'total')],
  'sales-customer': [qty('Sales', 'saleCount'), qty('Returns', 'returnCount'),
    amt('Sales before tax', 'sales'), amt('Returns before tax', 'returns'), amt('Net discounts', 'discount'),
    amt('Net revenue', 'netRevenue'), amt('Net tax', 'tax'), amt('Net total', 'total')],
  'expense-report': [qty('Entries', 'entryCount'), amt('Expenses', 'expenses'),
    amt('Reversals', 'reversals'), amt('Net', 'net')],
  'income-report': [qty('Entries', 'entryCount'), amt('Income', 'income'),
    amt('Reversals', 'reversals'), amt('Net', 'net')],
}

type ReportData = ReportRange & {
  items: Array<BreakdownItem | CashierItem | ExpenseItem | IncomeItem>
  totals: BreakdownTotals | CashierTotals | ExpenseTotals | IncomeTotals
}

export default function BreakdownReport({ token, scope, online, view }: {
  token: string; scope: WorkspaceScope; online: boolean; view: BreakdownView
}) {
  const { business, branch } = scope
  const today = localDay(business.timeZone)
  const config = views[view]
  const [filters, setFilters] = useState<ReportRange>({ from: `${today.slice(0, 7)}-01`, through: today, branchId: branch.id })
  const [applied, setApplied] = useState(filters)
  const report = useQuery({
    queryKey: ['reports', business.id, view, applied],
    queryFn: ({ signal }) => request<ReportData>(token, endpoint(business.id, config.path, applied), { signal }),
    enabled: online,
  })
  const data = report.data
  const cols = columns[view]
  const branchName = business.branches.find(({ id }) => id === applied.branchId)?.name ?? 'All branches'
  const rowLabel = (row: ReportData['items'][number]) =>
    'accountCode' in row ? `${row.accountCode} · ${row.accountName}`
      : 'sku' in row && row.sku ? `${row.label} (${row.sku})` : row.label

  function exportReport() {
    if (!data) return
    downloadCsv(`${view}-${data.from}-${data.through}.csv`, [
      ['From', data.from, 'Through', data.through, 'Branch', branchName, 'Currency', business.currency],
      [config.label, ...cols.map((column) => column.heading)],
      ...data.items.map((row) => [rowLabel(row), ...cols.map((column) => column.value(row as never))]),
      ['Total', ...cols.map((column) => column.value(data.totals as never))],
    ])
  }

  const cells = (row: ReportData['items'][number] | ReportData['totals']) =>
    cols.map((column) => <td className="numeric" key={column.heading}>{column.display(row as never, business.currency)}</td>)

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ClipboardList size={14} /> Dashboard <span>/</span> Reports</p><h1>{config.heading}</h1>
        <p className="page-subtitle">{branchName} <span className="light-dot" /> {config.subtitle}</p></div>
      <button type="button" className="button" disabled={!data || report.isError} onClick={exportReport}><Download size={16} /> Export CSV</button>
    </div>
    {!online && <p className="notice" role="status">Reconnect to run a report.</p>}
    <article className="card">
      <ReportFilters branches={business.branches} range={filters} onChange={setFilters}
        disabled={!online || report.isFetching} onRun={() => {
          if (filters === applied) void report.refetch()
          else setApplied(filters)
        }} />
      {report.isPending && online && <Skeleton className="table-skeleton" />}
      {report.isError && <div className="panel-notice"><ErrorNotice error={report.error} retry={online ? () => void report.refetch() : undefined} /></div>}
      {data && data.items.length === 0 && <Empty title={config.empty} />}
      {data && !!data.items.length && <div className="table-scroll"><table className="data-table" aria-label={config.heading}>
        <thead><tr><th scope="col">{config.label}</th>{cols.map((column) =>
          <th scope="col" className="numeric" key={column.heading}>{column.heading}</th>)}</tr></thead>
        <tbody>{data.items.map((row, index) => <tr key={'key' in row ? row.key : index}>
          <th scope="row">{rowLabel(row)}</th>{cells(row)}</tr>)}</tbody>
        <tfoot><tr><th scope="row">Total</th>{cells(data.totals)}</tr></tfoot>
      </table></div>}
    </article>
  </section>
}
