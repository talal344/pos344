import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ClipboardList, Download } from 'lucide-react'
import { endpoint, localDay, money, paymentLabels, request, type PaymentMethod, type WorkspaceScope } from './api'
import { downloadCsv } from './csv'
import { ReportFilters, type ReportRange } from './ReportFilters'
import { Empty, ErrorNotice, Skeleton } from './ui'

const columns = { sales: 'Sales amount', returns: 'Return amount', net: 'Net amount' } as const
type Amounts = Record<keyof typeof columns, string>
type Report = ReportRange & { items: Array<Amounts & { method: PaymentMethod }>; totals: Amounts }
const amountKeys = Object.keys(columns) as Array<keyof Amounts>

export default function PaymentMethodReport({ token, scope, online }: { token: string; scope: WorkspaceScope; online: boolean }) {
  const { business, branch } = scope
  const [filters, setFilters] = useState<ReportRange>(() => {
    const today = localDay(business.timeZone)
    return { from: `${today.slice(0, 7)}-01`, through: today, branchId: branch.id }
  })
  const [applied, setApplied] = useState(filters)
  const report = useQuery({
    queryKey: ['sales', business.id, 'payment-methods', applied],
    queryFn: ({ signal }) => request<Report>(token, endpoint(business.id, 'reports/payment-methods', applied), { signal }),
    enabled: online,
  })
  const data = report.data
  const branchName = business.branches.find(({ id }) => id === applied.branchId)?.name ?? 'All branches'

  function exportReport() {
    if (!data) return
    downloadCsv(`payment-methods-${data.from}-${data.through}.csv`, [
      ['From', data.from, 'Through', data.through, 'Branch', branchName, 'Currency', business.currency],
      ['Payment method', ...Object.values(columns)],
      ...data.items.map((item) => [paymentLabels[item.method], ...amountKeys.map((key) => item[key])]),
      ['Total', ...amountKeys.map((key) => data.totals[key])],
    ])
  }

  function cells(row: Amounts) {
    return amountKeys.map((key) => <td className="numeric" key={key}>{money(row[key], business.currency)}</td>)
  }

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ClipboardList size={14} /> Reports <span>/</span> Sales Reports</p>
        <h1>Payment method reports</h1><p className="page-subtitle">{branchName} <span className="light-dot" /> Returns use their posting date</p></div>
      <button type="button" className="button" disabled={!data?.items.length || report.isError} onClick={exportReport}>
        <Download size={16} /> Export CSV
      </button>
    </div>
    {!online && <p className="notice" role="status">Reconnect to run a report.</p>}
    <article className="card">
      <ReportFilters branches={business.branches} range={filters} onChange={setFilters} disabled={!online || report.isFetching}
        onRun={() => { if (filters === applied) void report.refetch(); else setApplied(filters) }} />
      {report.isPending && online && <Skeleton className="table-skeleton" />}
      {report.isError && <div className="panel-notice"><ErrorNotice error={report.error}
        retry={online ? () => void report.refetch() : undefined} /></div>}
      {data && !data.items.length && <Empty title="No posted sales or returns in this period" />}
      {!!data?.items.length && <>
        <div className="table-scroll"><table className="data-table" aria-label="Payment method totals">
          <thead><tr><th scope="col">Payment method</th>{Object.values(columns).map((label) =>
            <th scope="col" className="numeric" key={label}>{label}</th>)}</tr></thead>
          <tbody>{data.items.map((item) => <tr key={item.method}>
            <th scope="row">{paymentLabels[item.method]}</th>{cells(item)}
          </tr>)}</tbody>
          <tfoot><tr><th scope="row">Total</th>{cells(data.totals)}</tr></tfoot>
        </table></div>
        {data.items.some(({ method }) => method === 'on_account') &&
          <p className="panel-notice">On-account amounts reflect credit sales and return credits. Collections appear in Receivables.</p>}
      </>}
    </article>
  </section>
}
