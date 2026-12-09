import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, RefreshCw, TrendingUp } from 'lucide-react'
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { calendarDay, endpoint, money, quantity, request, type SalesForecastData, type WorkspaceScope } from './api'
import { Empty, ErrorNotice, Skeleton } from './ui'

const shortDay = (date: string) => calendarDay(date, { month: 'short', day: 'numeric' })
const fullDay = (date: string) => calendarDay(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
const compact = new Intl.NumberFormat('en', { notation: 'compact' })

export default function SalesForecast({ token, scope, online }: { token: string; scope: WorkspaceScope; online: boolean }) {
  const [days, setDays] = useState(7)
  const { business, branch } = scope
  const forecast = useQuery({
    queryKey: ['dashboard', business.id, 'sales-forecast', branch.id, days],
    queryFn: ({ signal }) => request<SalesForecastData>(token, endpoint(business.id, 'dashboard/sales-forecast', { branchId: branch.id, days }), { signal }),
    enabled: online,
  })
  const data = forecast.data
  const chart = data ? [
    ...data.history.map(({ date, revenue }) => ({ date, revenue, actual: Number(revenue) })),
    ...data.estimates.map(({ date, revenue }) => ({ date, revenue, estimate: Number(revenue) })),
  ] : []
  const first = data?.estimates[0]?.date
  const last = data?.estimates.at(-1)?.date
  const amount = (revenue: string) => money(revenue, business.currency)

  return <section className="page">
    <div className="page-heading">
      <div>
        <p className="breadcrumb"><TrendingUp size={14} /> Dashboard <span>/</span> Analytics</p>
        <h1>Sales forecast</h1>
        <p className="page-subtitle">{branch.name}<span className="light-dot" />Net sales revenue after returns and before tax</p>
      </div>
      <div className="page-actions">
        <label className="select-control"><CalendarDays size={16} />
          <select aria-label="Forecast period" value={days} onChange={(event) => setDays(Number(event.target.value))}>
            <option value={7}>7 days</option><option value={14}>14 days</option>
          </select>
        </label>
        <button className="button" type="button" onClick={() => void forecast.refetch()} disabled={!online || forecast.isFetching}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
    </div>
    {!online && <p className="notice" role="status">Reconnect to refresh the forecast.</p>}
    {online && forecast.isPending && <Skeleton className="table-skeleton" />}
    {forecast.isError && <ErrorNotice error={forecast.error} retry={online ? () => void forecast.refetch() : undefined} />}
    {data && <article className="card">
      <div className="card-heading">
        <div><h2>Estimated net revenue</h2>
          {first && last && data.estimatedTotal !== null && <p>{fullDay(first)} to {fullDay(last)} <strong>{amount(data.estimatedTotal)}</strong></p>}
          <p>Each estimate averages the last four completed occurrences of that weekday, including days with zero sales.</p>
        </div>
      </div>
      {data.status === 'insufficient_history' ? <Empty title="More sales history needed"
        description={`The branch needs 28 completed days of history and sales on at least ${data.minimumSalesDays} of those days. ${data.salesDays} days in the current window have sales.`} />
        : <>
          <div className="chart" aria-label="Actual and estimated net sales revenue">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chart} margin={{ left: 8, right: 14, top: 10, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="4 4" />
                <XAxis dataKey="date" tickFormatter={shortDay} minTickGap={27} tick={{ fill: 'var(--muted)', fontSize: 11 }} />
                <YAxis width={58} tick={{ fill: 'var(--muted)', fontSize: 11 }} tickFormatter={(value: number) => compact.format(value)} />
                <Tooltip formatter={(_value, name, item) => [
                  typeof item.payload?.revenue === 'string' ? amount(item.payload.revenue) : '', name,
                ]} labelFormatter={(value) => typeof value === 'string' ? fullDay(value) : value}
                contentStyle={{ background: 'var(--surface)', borderColor: 'var(--border)', borderRadius: 9, color: 'var(--text)' }} />
                <Legend />
                <Line dataKey="actual" name="Actual net revenue" stroke="var(--primary)" strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line dataKey="estimate" name="Estimated net revenue" stroke="var(--secondary)" strokeWidth={2} strokeDasharray="5 4"
                  dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <details className="chart-details" open>
            <summary>Daily estimates</summary>
            <div className="table-scroll"><table className="data-table" aria-label="Daily sales estimates">
              <thead><tr><th scope="col">Date</th><th scope="col" className="numeric">Estimated net revenue</th></tr></thead>
              <tbody>{data.estimates.map(({ date, revenue }) => <tr key={date}><td>{fullDay(date)}</td><td className="numeric">{amount(revenue)}</td></tr>)}</tbody>
            </table></div>
          </details>
        </>}
      {data.history.length > 0 && <details className="chart-details">
        <summary>Completed sales history</summary>
        <div className="table-scroll"><table className="data-table" aria-label="Completed sales history">
          <thead><tr><th scope="col">Date</th><th scope="col" className="numeric">Net revenue</th><th scope="col" className="numeric">Sales</th></tr></thead>
          <tbody>{data.history.map(({ date, revenue, salesCount }) => <tr key={date}><td>{fullDay(date)}</td>
            <td className="numeric">{amount(revenue)}</td><td className="numeric">{quantity(salesCount)}</td></tr>)}</tbody>
        </table></div>
      </details>}
    </article>}
  </section>
}
