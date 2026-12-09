import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, ReceiptText } from 'lucide-react'
import { businessDate, calendarDay, endpoint, localDay, money, request, type Business } from './api'
import { downloadCsv } from './csv'
import { Empty, ErrorNotice, Field, Modal, Skeleton } from './ui'

type Props = { token: string; business: Business }
type Dates = { from: string; through: string }
type Account = { code: string; name: string; type: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense'
  opening: string; debit: string; credit: string; balance: string }
type FinancialReport = Dates & {
  accounts: Account[]
  trialBalance: { opening: string; debit: string; credit: string; balance: string }
  profitAndLoss: { revenue: string; expenses: string; netIncome: string }
  balanceSheet: { assets: string; liabilities: string; equity: string; retainedEarnings: string; liabilitiesAndEquity: string }
}
type Period = { through: string; createdAt: string }

const dateDisplay: Intl.DateTimeFormatOptions = { dateStyle: 'medium' }

function previousDay(date: string) {
  const previous = new Date(`${date}T00:00:00Z`)
  previous.setUTCDate(previous.getUTCDate() - 1)
  return previous.toISOString().slice(0, 10)
}

function summaryFor(report: FinancialReport) {
  return {
    profit: [
      ['Revenue', report.profitAndLoss.revenue], ['Expenses', report.profitAndLoss.expenses],
      ['Net income', report.profitAndLoss.netIncome],
    ],
    balance: [
      ['Assets', report.balanceSheet.assets], ['Liabilities', report.balanceSheet.liabilities],
      ['Posted equity', report.balanceSheet.equity], ['Cumulative earnings', report.balanceSheet.retainedEarnings],
      ['Total liabilities and equity', report.balanceSheet.liabilitiesAndEquity],
    ],
  }
}

const statementViews = {
  'financial-statements': 'Financial statements',
  'profit-loss': 'Profit and loss statement',
  'balance-sheet': 'Balance sheet',
  'trial-balance': 'Trial balance',
} as const

function exportReport(report: FinancialReport, currency: string, view: keyof typeof statementViews) {
  const { profit, balance } = summaryFor(report)
  const trial = report.trialBalance
  const sections = {
    'trial-balance': [
      ['Trial balance'], ['Code', 'Account', 'Type', 'Opening balance', 'Debit', 'Credit', 'Closing balance'],
      ...report.accounts.map((account) => [account.code, account.name, account.type, account.opening, account.debit, account.credit, account.balance]),
      ['', 'Total', '', trial.opening, trial.debit, trial.credit, trial.balance],
    ],
    'profit-loss': [['Profit and loss'], ...profit],
    'balance-sheet': [['Balance sheet'], ...balance],
  }
  const rows = [['From', report.from, 'Through', report.through, 'Currency', currency]]
  const selected = view === 'financial-statements' ? Object.values(sections) : [sections[view]]
  for (const section of selected) rows.push([], ...section)
  downloadCsv(`${view}-${report.from}-${report.through}.csv`, rows)
}

export function FinancialStatements({ token, business, view = 'financial-statements' }: Props & { view?: keyof typeof statementViews }) {
  const today = localDay(business.timeZone)
  const [filters, setFilters] = useState<Dates>({ from: `${today.slice(0, 7)}-01`, through: today })
  const [dates, setDates] = useState(filters)
  const result = useQuery({
    queryKey: ['accounting', business.id, 'report', dates],
    queryFn: ({ signal }) => request<FinancialReport>(token, endpoint(business.id, 'accounting/report', dates), { signal }),
  })
  const report = result.data
  const summary = report && summaryFor(report)
  const format = (value: string) => money(value, business.currency)

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounting <span>/</span> Reports</p><h1>{statementViews[view]}</h1></div>
      <button className="button" type="button" disabled={!report || result.isError} onClick={() => { if (report) exportReport(report, business.currency, view) }}><Download size={16} /> Export CSV</button>
    </div>
    <article className="card">
      <div className="table-toolbar">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
          event.preventDefault()
          if (filters.from === dates.from && filters.through === dates.through) void result.refetch()
          else setDates(filters)
        }}>
          <Field label="From date"><input type="date" required value={filters.from} max={filters.through} onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></Field>
          <Field label="Through date"><input type="date" required value={filters.through} min={filters.from} onChange={(event) => setFilters({ ...filters, through: event.target.value })} /></Field>
          <button className="button button-primary" type="submit">Run report</button>
        </form>
      </div>
      {result.isPending && <Skeleton className="table-skeleton" />}
      {result.isError && <div className="panel-notice"><ErrorNotice error={result.error} retry={() => void result.refetch()} /></div>}
      {report && !result.isError && <>
        {(view === 'financial-statements' || view === 'profit-loss') && <Summary title="Profit and loss" subtitle={`${calendarDay(report.from, dateDisplay)} – ${calendarDay(report.through, dateDisplay)}`} rows={summary?.profit ?? []} format={format} />}
        {(view === 'financial-statements' || view === 'balance-sheet') && <Summary title="Balance sheet" subtitle={`As of ${calendarDay(report.through, dateDisplay)}`} rows={summary?.balance ?? []} format={format} />}
        {(view === 'financial-statements' || view === 'trial-balance') && <>
        <div className="card-heading"><div><h2>Trial balance</h2><p>Debit balances are positive. Credit balances are negative.</p></div></div>
        <div className="table-scroll"><table className="data-table">
          <thead><tr><th scope="col">Account</th><th scope="col">Type</th>
            {['Opening', 'Debit', 'Credit', 'Closing'].map((column) => <th className="numeric" key={column} scope="col">{column}</th>)}
          </tr></thead>
          <tbody>{report.accounts.map((account) => <tr key={account.code}>
            <td>{account.code} · {account.name}</td><td className="capitalize">{account.type}</td>
            {[account.opening, account.debit, account.credit, account.balance].map((value, index) =>
              <td key={index} className="numeric">{format(value)}</td>)}
          </tr>)}</tbody>
          <tfoot><tr><th scope="row" colSpan={2}>Total</th>
            {[report.trialBalance.opening, report.trialBalance.debit, report.trialBalance.credit, report.trialBalance.balance].map((value, index) =>
              <td key={index} className="numeric">{format(value)}</td>)}
          </tr></tfoot>
        </table></div>
        </>}
      </>}
    </article>
  </section>
}

function Summary({ title, subtitle, rows, format }: { title: string; subtitle: string; rows: string[][]; format: (value: string) => string }) {
  return <section>
    <div className="card-heading"><div><h2>{title}</h2><p>{subtitle}</p></div></div>
    <dl className="panel-notice space-y-2">{rows.map(([label = '', value = '0.00']) => <div className="flex justify-between gap-3" key={label}>
      <dt>{label}</dt><dd>{format(value)}</dd>
    </div>)}</dl>
  </section>
}

export function ChartOfAccounts({ token, business }: Props) {
  const accounts = useQuery({
    queryKey: ['accounting', business.id, 'accounts'],
    queryFn: ({ signal }) => request<Array<Pick<Account, 'code' | 'name' | 'type'>>>(token, endpoint(business.id, 'accounting/accounts'), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ReceiptText size={14} /> Accounts</p><h1>Chart of accounts</h1></div></div>
    <article className="card">
      {accounts.isPending && <Skeleton className="table-skeleton" />}
      {accounts.isError && <ErrorNotice error={accounts.error} retry={() => void accounts.refetch()} />}
      {accounts.data?.length === 0 && <Empty title="No accounts" />}
      {!!accounts.data?.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Code</th><th scope="col">Account</th><th scope="col">Type</th></tr></thead>
        <tbody>{accounts.data.map((account) => <tr key={account.code}>
          <th scope="row">{account.code}</th><td>{account.name}</td><td className="capitalize">{account.type}</td>
        </tr>)}</tbody>
      </table></div>}
    </article>
  </section>
}

export function AccountingPeriods({ token, business }: Props) {
  const client = useQueryClient()
  const key = ['accounting', business.id, 'periods']
  const periods = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => request<Period[]>(token, endpoint(business.id, 'accounting/periods'), { signal }),
  })
  const [through, setThrough] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState<unknown>()
  const last = periods.data?.[0]
  const yesterday = previousDay(localDay(business.timeZone))
  const valid = !!through && through <= yesterday && (!last || through > last.through)

  async function closePeriod() {
    if (posting || !valid) return
    setError(undefined)
    setPosting(true)
    try {
      await request(token, endpoint(business.id, 'accounting/periods/close'), { method: 'POST', body: JSON.stringify({ through }) })
      await client.invalidateQueries({ queryKey: key })
      setConfirming(false)
      setThrough('')
    } catch (caught) {
      setError(caught)
    } finally {
      setPosting(false)
    }
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ReceiptText size={14} /> Accounting <span>/</span> Controls</p><h1>Accounting periods</h1></div></div>
    <article className="card">
      <div className="card-heading"><div><h2>Period closes</h2>{last && <p>Closed through {calendarDay(last.through, dateDisplay)}</p>}</div></div>
      {business.permissions.includes('accounting.close') && periods.isSuccess && <div className="table-toolbar">
        <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); if (valid) setConfirming(true) }}>
          <Field label="Close through date"><input type="date" required value={through} max={yesterday}
            onChange={(event) => setThrough(event.target.value)} /></Field>
          <button className="button button-primary" type="submit" disabled={!valid}>Review close</button>
        </form>
      </div>}
      {periods.isPending && <Skeleton className="table-skeleton" />}
      {periods.isError && <div className="panel-notice"><ErrorNotice error={periods.error} retry={() => void periods.refetch()} /></div>}
      {periods.data?.length === 0 && <Empty title="No periods closed" />}
      {!!periods.data?.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Closed through</th><th scope="col">Recorded at</th></tr></thead>
        <tbody>{periods.data.map((period) => <tr key={period.through}>
          <td>{calendarDay(period.through, dateDisplay)}</td><td>{businessDate(period.createdAt, business.timeZone)}</td>
        </tr>)}</tbody>
      </table></div>}
    </article>
    {confirming && <Modal title="Close accounting period" description={`Posting is locked through ${calendarDay(through, dateDisplay)} after confirmation.`}
      onClose={() => { if (!posting) { setConfirming(false); setError(undefined) } }}>
      {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
      <div className="modal-actions">
        <button className="button" type="button" disabled={posting} onClick={() => { setConfirming(false); setError(undefined) }}>Cancel</button>
        <button className="button button-primary" type="button" disabled={posting || !valid} onClick={() => void closePeriod()}>{posting ? 'Closing…' : 'Close period'}</button>
      </div>
    </Modal>}
  </section>
}
