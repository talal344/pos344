import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { Activity, ArrowRight, CalendarDays, CircleDollarSign, LayoutDashboard, Package, ReceiptText, RefreshCw, ShoppingCart, TriangleAlert, TrendingUp, Users, Zap } from 'lucide-react'
import { businessDate, calendarDay, endpoint, money, quantity, request } from './api'
import type { DashboardData, WorkspaceScope } from './api'
import { Empty, ErrorNotice, Skeleton, Status } from './ui'

type Props = {
  token: string
  scope: WorkspaceScope
  canProducts: boolean
  canSales: boolean
  openProducts: () => void
  openSales: () => void
  quickActions?: Array<{ id: string; label: string; hint: string; onClick: () => void }>
}

export default function Dashboard({ token, scope, canProducts, canSales, openProducts, openSales, quickActions = [] }: Props) {
  const [days, setDays] = useState(7)
  const chartId = useId()
  const { business, branch } = scope
  const dashboard = useQuery({
    queryKey: ['dashboard', business.id, branch.id, days],
    queryFn: ({ signal }) => request<DashboardData>(token, endpoint(business.id, 'dashboard', { branchId: branch.id, days }), { signal }),
  })
  const data = dashboard.data
  const metrics = data?.metrics
  const chartData = data?.dailySales.map((item) => ({ ...item, revenue: Number(item.revenue) })) ?? []
  const today = new Intl.DateTimeFormat('en', { timeZone: business.timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date())

  const cards = metrics ? [
    { label: 'Net sales revenue', value: money(metrics.revenue, business.currency), icon: CircleDollarSign, tint: 'indigo', caption: 'After returns and excluding tax' },
    { label: 'Transactions', value: quantity(metrics.salesCount), icon: ReceiptText, tint: 'blue', caption: `Last ${days} days` },
    { label: 'Average sale', value: money(metrics.averageSale, business.currency), icon: TrendingUp, tint: 'teal', caption: `Last ${days} days` },
    { label: 'Active products', value: quantity(metrics.productsCount), icon: Package, tint: 'purple', caption: 'Business catalog' },
    { label: 'Low stock', value: quantity(metrics.lowStockCount), icon: TriangleAlert, tint: 'amber', caption: 'Selected branch' },
  ] : []

  return <section className="page dashboard">
    <div className="page-heading">
      <div>
        <p className="breadcrumb"><LayoutDashboard size={14} /> Dashboard <span>/</span> Business overview</p>
        <h1>Business overview</h1>
        <p className="page-subtitle">{branch.name}<span className="light-dot" />{today}</p>
      </div>
      <div className="page-actions">
        <label className="select-control"><CalendarDays size={16} /><select aria-label="Dashboard date range" value={days} onChange={(event) => setDays(Number(event.target.value))}>
          <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
        </select></label>
        <button className="button" type="button" onClick={() => void dashboard.refetch()} disabled={dashboard.isFetching}><RefreshCw size={15} /> Refresh</button>
      </div>
    </div>
    {!!quickActions.length && <div className="quick-tiles">
      {quickActions.map((action) => {
        const Icon = action.id === 'quick-sale' ? Zap : action.id === 'sale-new' ? ShoppingCart
          : action.id === 'customer-new' ? Users : action.id === 'products' ? Package : ReceiptText
        return <button className="quick-tile" key={action.id} type="button" onClick={action.onClick}>
          <span className="metric-icon tint-indigo"><Icon size={18} /></span>
          <span>{action.label}<small>{action.hint}</small></span>
        </button>
      })}
    </div>}
    {dashboard.isPending && <div className="kpi-grid">{Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="kpi-skeleton" />)}</div>}
    {dashboard.isError && <ErrorNotice error={dashboard.error} retry={() => void dashboard.refetch()} />}
    {data && <>
      <div className="kpi-grid">
        {cards.map(({ label, value, icon: Icon, tint, caption }) => <div className="card metric-card" key={label}>
          <div className="metric-header"><span className={`metric-icon tint-${tint}`}><Icon size={17} /></span><p>{label}</p></div>
          <strong className="metric-value" title={value}>{value}</strong>
          <small>{caption}</small>
        </div>)}
      </div>
      <div className="dashboard-grid">
        <article className="card revenue-panel">
          <div className="card-heading"><div><h2>Sales performance</h2><p>Daily sales revenue for {branch.name}</p></div>
            <span className="legend"><i /> Revenue</span>
          </div>
          {chartData.length > 0 ? <>
            <div className="chart" aria-label="Daily sales revenue chart">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ left: 1, right: 10, top: 10, bottom: 0 }}>
                  <defs><linearGradient id={chartId} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="var(--primary)" stopOpacity={0.19} /><stop offset="100%" stopColor="var(--primary)" stopOpacity={0.015} /></linearGradient></defs>
                  <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="4 4" />
                  <XAxis dataKey="date" tickLine={false} axisLine={false} tickMargin={12} minTickGap={19} tick={{ fill: 'var(--muted)', fontSize: 11 }} tickFormatter={(value: string) => calendarDay(value, { month: 'short', day: 'numeric' })} />
                  <YAxis tickLine={false} axisLine={false} tickMargin={8} width={46} allowDecimals={false} tick={{ fill: 'var(--muted)', fontSize: 11 }} tickFormatter={(value: number) => Intl.NumberFormat('en', { notation: 'compact' }).format(value)} />
                  <Tooltip formatter={(value) => money(Number(value), business.currency)} labelFormatter={(value) => typeof value === 'string' ? calendarDay(value, { weekday: 'short', month: 'short', day: 'numeric' }) : value} contentStyle={{ background: 'var(--surface)', borderColor: 'var(--border)', borderRadius: 9, color: 'var(--text)' }} />
                  <Area type="monotone" dataKey="revenue" name="Revenue" stroke="var(--primary)" strokeWidth={2.5} fill={`url(#${chartId})`} isAnimationActive={false} activeDot={{ r: 4 }} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <details className="chart-details">
              <summary>Daily values</summary>
              <table className="data-table"><thead><tr><th>Day</th><th className="numeric">Revenue</th><th className="numeric">Sales</th></tr></thead><tbody>{data.dailySales.map((day) => <tr key={day.date}><td>{calendarDay(day.date, { month: 'short', day: 'numeric' })}</td><td className="numeric">{money(day.revenue, business.currency)}</td><td className="numeric">{quantity(day.salesCount)}</td></tr>)}</tbody></table>
            </details>
          </> : <Empty title="No sales in this period" description="Sales will appear here as they’re recorded." />}
        </article>
        <article className="card stock-panel">
          <div className="card-heading"><div><h2>Low stock</h2><p>Products at or below reorder level</p></div><span className="metric-icon tint-amber"><TriangleAlert size={17} /></span></div>
          {data.lowStock.length > 0 ? <ul className="stock-list">
            {data.lowStock.slice(0, 5).map((product) => <li key={product.id}>
              <span className="stock-icon"><Package size={16} /></span>
              <div><strong>{product.name}</strong><small>{product.sku}</small></div>
              <span className="stock-count">{quantity(product.stock)} remaining</span>
            </li>)}
          </ul> : <Empty title="No low-stock products" description="Stock alerts will appear when products reach their reorder level." />}
          {canProducts && <footer className="card-footer"><button className="text-button" onClick={openProducts} type="button">View products <ArrowRight size={15} /></button></footer>}
        </article>
      </div>
      <article className="card recent-panel">
        <div className="card-heading"><div className="heading-with-icon"><span className="metric-icon tint-indigo"><Activity size={17} /></span><div><h2>Recent transactions</h2><p>Latest sales recorded for this branch</p></div></div>
          {canSales && <button className="text-button" type="button" onClick={openSales}>View sales <ArrowRight size={15} /></button>}
        </div>
        {data.recentSales.length ? <div className="table-scroll">
          <table className="data-table"><thead><tr><th>Invoice</th><th>Date and time</th><th>Status</th><th className="numeric">Total</th></tr></thead>
            <tbody>{data.recentSales.map((sale) => <tr key={sale.id}><td><span className="table-primary">{sale.number}</span></td><td>{businessDate(sale.createdAt, business.timeZone)}</td><td><Status value={sale.status} /></td><td className="numeric">{money(sale.total, business.currency)}</td></tr>)}</tbody>
          </table>
        </div> : <Empty title="No transactions yet" description="Completed sales will appear here." />}
      </article>
    </>}
  </section>
}
