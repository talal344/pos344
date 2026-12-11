import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, ReceiptText } from 'lucide-react'
import { businessDate, endpoint, localDay, money, request, type Business, type Page } from './api'
import { downloadCsv } from './csv'
import { TablePage } from './InventoryCommon'
import ManualJournalDialog, { type ReversalTarget } from './ManualJournal'
import { ErrorNotice, Field, Modal, Skeleton } from './ui'

type View = 'journal-entries' | 'general-ledger' | 'cashbook'
type Account = { code: string; name: string }
type Amounts = { debit: string; credit: string }
type PostedEntry = Amounts & { id: string; description: string; postedAt: string; source: string }
type Journal = PostedEntry & { lines: Array<Amounts & Account & { id: string }>;
  manual?: { postingDate: string; recordedAt: string; reversesId: string | null; reversedById: string | null } }
type LedgerRow = PostedEntry & { balance: string }
type LedgerPage = Page<LedgerRow> & Amounts & { account: Account; opening: string; balance: string }
type Dates = { from: string; through: string }
type Context = { token: string; business: Business }
const headings = { 'journal-entries': 'Journal entries', 'general-ledger': 'General ledger', cashbook: 'Cashbook' }
const sources: Record<string, string> = {
  sale: 'Sale', sale_return: 'Sale return', inventory: 'Inventory', payables: 'Supplier payables', receivables: 'Customer receivables',
  register_transfer: 'Drawer transfer', manual_journal: 'Manual journal', manual_journal_reversal: 'Manual journal reversal',
  expense: 'Expense', income: 'Income', petty_cash: 'Petty cash',
}
const sourceLabel = (source: string) => sources[source] ?? 'Other posting'
const cashCode = '1000'

export default function Ledger({ token, business, view }: Context & { view: View }) {
  const [filters, setFilters] = useState(() => {
    const today = localDay(business.timeZone)
    return { from: `${today.slice(0, 7)}-01`, through: today, account: cashCode }
  })
  const [applied, setApplied] = useState(filters)
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<string>()
  const [newManual, setNewManual] = useState(false)
  const [reversal, setReversal] = useState<ReversalTarget>()
  const journalView = view === 'journal-entries'
  const accountQuery = useQuery({
    queryKey: ['accounting', business.id, 'accounts'],
    queryFn: ({ signal }) => request<Account[]>(token, endpoint(business.id, 'accounting/accounts'), { signal }),
    enabled: view === 'general-ledger',
  })
  const period: Dates = { from: applied.from, through: applied.through }
  const journals = useQuery({
    queryKey: ['accounting', business.id, 'journals', period, page],
    queryFn: ({ signal }) => request<Page<PostedEntry>>(token, endpoint(business.id, 'accounting/journals', { ...period, page }), { signal }),
    enabled: journalView,
  })
  const ledger = useQuery({
    queryKey: ['accounting', business.id, 'ledger', applied, page],
    queryFn: ({ signal }) => request<LedgerPage>(token, endpoint(business.id, 'accounting/ledger', { ...applied, page }), { signal }),
    enabled: !journalView,
  })
  const result = journalView ? journals : ledger
  const balances = journalView ? undefined : ledger.data
  const currency = (value: string) => money(value, business.currency)
  const posted = (value: string) => businessDate(value, business.timeZone)
  const headers = ['Posted', 'Source', 'Description', 'Debit', 'Credit']
  if (!journalView) headers.push('Running balance')

  function showPosted(id: string, date: string) {
    setPage(1)
    if (date < applied.from || date > applied.through) {
      const range = { from: `${date.slice(0, 7)}-01`, through: date, account: applied.account }
      setFilters(range)
      setApplied(range)
    }
    setNewManual(false)
    setReversal(undefined)
    setSelected(id)
  }

  function exportPage() {
    if (!result.data) return
    const records = (balances?.items ?? journals.data?.items ?? []).map((entry) => {
      const fields = [posted(entry.postedAt), sourceLabel(entry.source), entry.description, entry.debit, entry.credit]
      if ('balance' in entry) fields.push(String(entry.balance))
      return fields
    })
    downloadCsv(`${view}-${applied.from}-${applied.through}-page-${page}.csv`, [
      ['From', applied.from, 'Through', applied.through, 'Currency', business.currency, 'Time zone', business.timeZone, 'Page', String(page)],
      ...(balances ? [['Account', balances.account.code, balances.account.name]] : []),
      headers, ...records,
    ])
  }

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounts</p><h1>{headings[view]}</h1>
        {balances && <p className="page-subtitle">{balances.account.code} · {balances.account.name}</p>}</div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="button" disabled={!result.data?.items.length || result.isError} onClick={exportPage}>
          <Download size={16} /> Export this page
        </button>
        {journalView && business.permissions.includes('accounting.write') && <button type="button" className="button button-primary"
          onClick={() => setNewManual(true)}>New manual journal</button>}
      </div>
    </div>
    <article className="card">
      <div className="table-toolbar"><form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault()
        setPage(1)
        if (filters === applied && page === 1) void result.refetch()
        else setApplied(filters)
      }}>
        <Field label="From date"><input type="date" required max={filters.through} value={filters.from}
          onChange={(event) => setFilters({ ...filters, from: event.target.value })} /></Field>
        <Field label="Through date"><input type="date" required min={filters.from} value={filters.through}
          onChange={(event) => setFilters({ ...filters, through: event.target.value })} /></Field>
        {view === 'general-ledger' && <Field label="Account"><select value={filters.account} disabled={!accountQuery.data}
          onChange={(event) => setFilters({ ...filters, account: event.target.value })}>
          {!accountQuery.data && <option value={cashCode}>Loading accounts</option>}
          {accountQuery.data?.map((account) => <option key={account.code} value={account.code}>{account.code} · {account.name}</option>)}
        </select></Field>}
        <button type="submit" className="button button-primary" disabled={result.isFetching}>Run report</button>
      </form></div>
      {view === 'general-ledger' && accountQuery.isError && <ErrorNotice error={accountQuery.error} retry={() => void accountQuery.refetch()} />}
      {balances && !result.isError && <div className="panel-notice">
        <dl className="flex flex-wrap gap-6" aria-label="Account totals">
          {Object.entries({ Opening: balances.opening, Debits: balances.debit, Credits: balances.credit, Closing: balances.balance })
            .map(([label, amount]) => <div key={label}><dt>{label}</dt><dd className="font-semibold">{currency(amount)}</dd></div>)}
        </dl>
      </div>}
      <TablePage data={result.data} loading={result.isPending} error={result.error} retry={() => void result.refetch()}
        page={page} setPage={setPage} headers={headers} render={(balances?.items ?? journals.data?.items ?? []).map((entry) =>
          <tr key={entry.id}><td>{posted(entry.postedAt)}</td><td>{sourceLabel(entry.source)}</td>
            <td><button className="text-button text-left" type="button" onClick={() => setSelected(entry.id)}>{entry.description}</button></td>
            <td className="numeric">{currency(entry.debit)}</td><td className="numeric">{currency(entry.credit)}</td>
            {'balance' in entry && <td className="numeric">{currency(String(entry.balance))}</td>}
          </tr>)} />
    </article>
    {selected && !reversal && <JournalDetails token={token} business={business} id={selected} close={() => setSelected(undefined)}
      open={setSelected} reverse={setReversal} />}
    {(newManual || reversal) && <ManualJournalDialog token={token} business={business} reversal={reversal} onSaved={showPosted}
      close={() => { setNewManual(false); setReversal(undefined) }} />}
  </section>
}

function JournalDetails({ token, business, id, close, open, reverse }: Context & {
  id: string; close: () => void; open: (id: string) => void; reverse: (target: ReversalTarget) => void
}) {
  const journal = useQuery({
    queryKey: ['accounting', business.id, 'journal', id],
    queryFn: ({ signal }) => request<Journal>(token, endpoint(business.id, `accounting/journals/${id}`), { signal }),
  })
  const entry = journal.data
  const manual = entry?.manual
  const reversesId = manual?.reversesId
  const reversedById = manual?.reversedById
  const canReverse = manual && !reversesId && !reversedById && business.permissions.includes('accounting.write')
  const currency = (value: string) => money(value, business.currency)
  return <Modal title="Journal entry" description={entry?.description ?? 'Posted account lines'} className="receipt-dialog" onClose={close}>
    {journal.isPending && <Skeleton className="table-skeleton" />}
    {journal.isError && <ErrorNotice error={journal.error} retry={() => void journal.refetch()} />}
    {entry && <div className="receipt-body">
      <div className="panel-notice">
        <p>{sourceLabel(entry.source)} · {businessDate(entry.postedAt, business.timeZone)}</p>
        <p className="break-all">{entry.id}</p>
        {manual && <p>Recorded {businessDate(manual.recordedAt, business.timeZone)}</p>}
        {reversesId && <button type="button" className="text-button" onClick={() => open(reversesId)}>View original journal</button>}
        {reversedById && <button type="button" className="text-button" onClick={() => open(reversedById)}>View reversal</button>}
      </div>
      <div className="table-scroll"><table className="data-table" aria-label="Journal account lines">
        <thead><tr><th scope="col">Account</th><th scope="col">Debit</th><th scope="col">Credit</th></tr></thead>
        <tbody>{entry.lines.map((line) => <tr key={line.id}><th scope="row">{line.code} · {line.name}</th>
          <td className="numeric">{currency(line.debit)}</td><td className="numeric">{currency(line.credit)}</td></tr>)}</tbody>
        <tfoot><tr><th scope="row">Total posted</th><td className="numeric">{currency(entry.debit)}</td>
          <td className="numeric">{currency(entry.credit)}</td></tr></tfoot>
      </table></div>
      {canReverse && <div className="modal-actions"><button type="button" className="button"
        onClick={() => reverse({ id: entry.id, description: entry.description, postingDate: manual.postingDate })}>Reverse manual journal</button></div>}
    </div>}
  </Modal>
}
