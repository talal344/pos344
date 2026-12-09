import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Download } from 'lucide-react'
import { calendarDay, endpoint, localDay, money, quantity, request, type WorkspaceScope } from './api'
import { downloadCsv } from './csv'
import { ReportFilters, type ReportRange } from './ReportFilters'
import { Empty, ErrorNotice, Field, Skeleton } from './ui'

const groups = { day: 'Day', week: 'Week starting Monday', month: 'Month', year: 'Year', branch: 'Branch' }
type Filters = ReportRange & { groupBy: keyof typeof groups }
type Totals = { saleCount: number; returnCount: number; sales: string; returns: string; discount: string; netRevenue: string; tax: string; total: string }
type SalesReportData = Filters & { items: Array<Totals & { key: string; label: string }>; totals: Totals }
const counts = { saleCount: 'Sales', returnCount: 'Returns' } as const
const amounts = { sales: 'Sales before tax', returns: 'Returns before tax', discount: 'Net discounts', netRevenue: 'Net revenue', tax: 'Net tax', total: 'Net total' } as const
const countKeys = Object.keys(counts) as Array<keyof typeof counts>
const amountKeys = Object.keys(amounts) as Array<keyof typeof amounts>

const reportViews = {
  'sales-report': { heading: 'Sales report', group: 'day' },
  'sales-daily': { heading: 'Daily sales', group: 'day' },
  'sales-monthly': { heading: 'Monthly sales', group: 'month' },
  'sales-yearly': { heading: 'Yearly sales', group: 'year' },
  'sales-branch': { heading: 'Branch-wise sales', group: 'branch' },
  'sales-returns-report': { heading: 'Sales return reports', group: 'day' },
} as const

export default function SalesReport({ token, scope, online, view = 'sales-report' }: {
  token: string; scope: WorkspaceScope; online: boolean; view?: keyof typeof reportViews
}) {
  const { business, branch } = scope
  const today = localDay(business.timeZone)
  const { heading, group } = reportViews[view]
  const [filters, setFilters] = useState<Filters>({
    from: group === 'year' || group === 'month' ? `${today.slice(0, 4)}-01-01` : `${today.slice(0, 7)}-01`,
    through: today, groupBy: group, branchId: group === 'branch' ? undefined : branch.id,
  })
  const [applied, setApplied] = useState(filters)
  const report = useQuery({
    queryKey: ['sales', business.id, 'sales-report', applied],
    queryFn: ({ signal }) => request<SalesReportData>(token, endpoint(business.id, 'reports/sales', applied), { signal }),
    enabled: online,
  })
  const data = report.data
  const returnsOnly = view === 'sales-returns-report'
  const visibleCounts = returnsOnly ? countKeys.filter((key) => key === 'returnCount') : countKeys
  const visibleAmounts = returnsOnly ? amountKeys.filter((key) => key === 'returns') : amountKeys
  const rows = data?.items.filter((item) => !returnsOnly || item.returnCount > 0) ?? []
  const columns = [...visibleCounts.map((key) => counts[key]), ...visibleAmounts.map((key) => amounts[key])]
  const branchName = business.branches.find(({ id }) => id === applied.branchId)?.name ?? 'All branches'
  const reportLabel = data?.groupBy === 'branch' ? 'Branch' : 'Period starting'
  const period = (label: string) => data?.groupBy === 'branch' ? label
    : data?.groupBy === 'year' ? label.slice(0, 4)
      : data?.groupBy === 'month' ? calendarDay(label, { month: 'long', year: 'numeric' }) : calendarDay(label, { dateStyle: 'medium' })

  function exportReport() {
    if (!data) return
    const values = (row: Totals) => [...visibleCounts.map((key) => String(row[key])), ...visibleAmounts.map((key) => row[key])]
    downloadCsv(`sales-report-${data.from}-${data.through}.csv`, [
      ['From', data.from, 'Through', data.through, 'Branch', branchName, 'Grouped by', groups[data.groupBy], 'Currency', business.currency],
      [reportLabel, ...columns],
      ...rows.map((item) => [item.label, ...values(item)]),
      ['Total', ...values(data.totals)],
    ])
  }

  function cells(row: Totals) {
    return [...visibleCounts.map((key) => <td className="numeric" key={key}>{quantity(row[key])}</td>),
      ...visibleAmounts.map((key) => <td className="numeric" key={key}>{money(row[key], business.currency)}</td>)]
  }

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ClipboardList size={14} /> Dashboard <span>/</span> Analytics</p><h1>{heading}</h1>
        <p className="page-subtitle">{branchName} <span className="light-dot" /> Returns use their posting date</p></div>
      <button type="button" className="button" disabled={!data || report.isError} onClick={exportReport}><Download size={16} /> Export CSV</button>
    </div>
    {!online && <p className="notice" role="status">Reconnect to run a report.</p>}
    <article className="card">
      <ReportFilters branches={business.branches} range={filters} onChange={(range) => setFilters({ ...filters, ...range })}
        disabled={!online || report.isFetching} onRun={() => {
          if (filters === applied) void report.refetch()
          else setApplied(filters)
        }}>
        <Field label="Group by"><select value={filters.groupBy}
          onChange={(event) => setFilters({ ...filters, groupBy: event.target.value as Filters['groupBy'] })}>
          {Object.entries(groups).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></Field>
      </ReportFilters>
      {report.isPending && online && <Skeleton className="table-skeleton" />}
      {report.isError && <div className="panel-notice"><ErrorNotice error={report.error} retry={online ? () => void report.refetch() : undefined} /></div>}
      {data && rows.length === 0 && <Empty title={returnsOnly ? 'No posted returns in this period' : 'No posted sales or returns in this period'} />}
      {data && !!rows.length && <div className="table-scroll"><table className="data-table" aria-label="Grouped sales report">
        <thead><tr><th scope="col">{reportLabel}</th>{columns.map((label) =>
          <th scope="col" className="numeric" key={label}>{label}</th>)}</tr></thead>
        <tbody>{rows.map((item) => <tr key={item.key}><th scope="row">{period(item.label)}</th>{cells(item)}</tr>)}</tbody>
        <tfoot><tr><th scope="row">Total</th>{cells(data.totals)}</tr></tfoot>
      </table></div>}
    </article>
  </section>
}
