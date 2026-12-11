import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, ReceiptText } from 'lucide-react'
import { businessDate, endpoint, localDay, money, request, type Business, type Page } from './api'
import { downloadCsv } from './csv'
import { TablePage } from './InventoryCommon'
import { ErrorNotice, Field } from './ui'

type Context = { token: string; business: Business }
type Kind = 'customer' | 'supplier'
type Contact = {
  id: string; name: string; phone: string | null; email: string | null; status: string
}
type ContactBalance = Contact & { balance: string; lastActivityAt: string | null }
type ContactPage = Page<ContactBalance> & { outstanding: string }
type Entry = {
  id: string; postedAt: string; description: string; source: string; reference: string | null
  branchName: string | null; debit: string; credit: string; balance: string
}
type Statement = Page<Entry> & {
  contact: Contact; opening: string; debit: string; credit: string; balance: string
}

const sources: Record<string, string> = {
  sale: 'Credit sale', receivables: 'Customer payment', sale_return: 'Sale return',
  supplier_invoice: 'Supplier invoice', supplier_payment: 'Supplier payment',
  supplier_reversal: 'Supplier reversal',
}
const labels = {
  customer: {
    title: 'Customer ledger', plural: 'Customers', balance: 'Balance due',
    outstanding: 'Total outstanding from customers',
    subtitle: 'Credit sales, payments and returns for each customer account.',
  },
  supplier: {
    title: 'Supplier ledger', plural: 'Suppliers', balance: 'Balance payable',
    outstanding: 'Total payable to suppliers',
    subtitle: 'Supplier invoices and payments for each supplier account.',
  },
} as const

export default function ContactLedger({ token, business, kind }: Context & { kind: Kind }) {
  const text = labels[kind]
  const path = `accounting/${kind}-ledger`
  const today = localDay(business.timeZone)
  const [search, setSearch] = useState('')
  const [listPage, setListPage] = useState(1)
  const [selected, setSelected] = useState<ContactBalance>()
  const [from, setFrom] = useState(() =>
    new Date(Date.parse(today) - 364 * 86_400_000).toISOString().slice(0, 10))
  const [through, setThrough] = useState(today)
  const [branchId, setBranchId] = useState('')
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<unknown>()
  const currency = (value: string) => money(value, business.currency)

  const contacts = useQuery({
    queryKey: [`${kind}-ledger`, business.id, search.trim(), listPage],
    queryFn: ({ signal }) => request<ContactPage>(token,
      endpoint(business.id, path, { q: search.trim(), page: listPage }), { signal }),
  })
  const filters = { from, through, ...(kind === 'customer' && branchId && { branchId }) }
  const statement = useQuery({
    queryKey: [`${kind}-ledger`, business.id, selected?.id, filters, page],
    queryFn: ({ signal }) => request<Statement>(token,
      endpoint(business.id, `${path}/${selected?.id}`, { ...filters, page }), { signal }),
    enabled: Boolean(selected),
  })
  const totals = statement.data

  async function exportStatement() {
    if (!selected || exporting) return
    setExporting(true)
    setExportError(undefined)
    try {
      const entries: Entry[] = []
      let opening = '0.00'
      let closing = '0.00'
      for (let next = 1; next <= 100; next += 1) {
        const data = await request<Statement>(token,
          endpoint(business.id, `${path}/${selected.id}`, { ...filters, page: next, limit: 100 }))
        opening = data.opening
        closing = data.balance
        entries.push(...data.items)
        if (entries.length >= data.total) break
      }
      const slug = selected.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || kind
      downloadCsv(`${kind}-ledger-${slug}-${from}-${through}.csv`, [
        [text.title, selected.name, 'From', from, 'Through', through,
          'Currency', business.currency, 'Time zone', business.timeZone],
        ['Posted', 'Source', 'Reference', 'Description',
          ...(kind === 'customer' ? ['Branch'] : []), 'Debit', 'Credit', text.balance],
        ['', '', '', 'Opening balance', ...(kind === 'customer' ? [''] : []), '', '', opening],
        ...entries.map((entry) => [
          businessDate(entry.postedAt, business.timeZone), sources[entry.source] ?? 'Other posting',
          entry.reference ?? '', entry.description,
          ...(kind === 'customer' ? [entry.branchName ?? ''] : []),
          entry.debit, entry.credit, entry.balance,
        ]),
        ['', '', '', 'Closing balance', ...(kind === 'customer' ? [''] : []), '', '', closing],
      ])
    } catch (error) {
      setExportError(error)
    } finally {
      setExporting(false)
    }
  }

  const headers = ['Posted', 'Source', 'Reference', 'Description',
    ...(kind === 'customer' ? ['Branch'] : []), 'Debit', 'Credit', text.balance]

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounts</p>
        <h1>{text.title}</h1><p className="page-subtitle">{text.subtitle}</p></div>
    </div>
    <article className="card">
      <div className="card-heading"><div><h2>{text.plural}</h2>
        {contacts.isSuccess && <p>{text.outstanding}: {currency(contacts.data.outstanding)}.</p>}
      </div></div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => event.preventDefault()}>
        <Field label="Search"><input type="search" maxLength={120} value={search}
          placeholder="Name, phone or email"
          onChange={(event) => { setSearch(event.target.value); setListPage(1) }} /></Field>
      </form>
      <TablePage data={contacts.data} loading={contacts.isPending} error={contacts.error}
        retry={() => void contacts.refetch()} page={listPage} setPage={setListPage}
        headers={['Name', 'Phone', 'Email', text.balance, 'Last activity', 'Actions']}
        render={contacts.data?.items.map((contact) => <tr key={contact.id}>
          <td>{contact.name}{contact.status === 'archived' && <><br /><small>Archived</small></>}</td>
          <td>{contact.phone ?? '—'}</td>
          <td>{contact.email ?? '—'}</td>
          <td className="numeric">{currency(contact.balance)}</td>
          <td>{contact.lastActivityAt ? businessDate(contact.lastActivityAt, business.timeZone) : '—'}</td>
          <td><button type="button" className="text-button" onClick={() => { setSelected(contact); setPage(1) }}>
            {selected?.id === contact.id ? 'Viewing' : 'View statement'}</button></td>
        </tr>)} />
    </article>
    {selected && <article className="card">
      <div className="card-heading"><div><h2>{selected.name}</h2>
        <p>Statement from {from} through {through}.</p></div>
        <button type="button" className="button" disabled={exporting || !totals} onClick={() => void exportStatement()}>
          <Download size={16} /> {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
      </div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => event.preventDefault()}>
        <Field label="From"><input type="date" required max={through} value={from}
          onChange={(event) => { setFrom(event.target.value); setPage(1) }} /></Field>
        <Field label="Through"><input type="date" required min={from} max={today} value={through}
          onChange={(event) => { setThrough(event.target.value); setPage(1) }} /></Field>
        {kind === 'customer' && <Field label="Branch"><select value={branchId}
          onChange={(event) => { setBranchId(event.target.value); setPage(1) }}>
          <option value="">All branches</option>
          {business.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select></Field>}
      </form>
      {exportError !== undefined && <div className="panel-notice"><ErrorNotice error={exportError} /></div>}
      {totals && !statement.isError && <div className="panel-notice">
        <dl className="flex flex-wrap gap-6" aria-label="Statement totals">
          {Object.entries({ Opening: totals.opening, Debits: totals.debit, Credits: totals.credit, Closing: totals.balance })
            .map(([label, amount]) => <div key={label}><dt>{label}</dt><dd className="font-semibold">{currency(amount)}</dd></div>)}
        </dl>
      </div>}
      <TablePage data={statement.data} loading={statement.isPending} error={statement.error}
        retry={() => void statement.refetch()} page={page} setPage={setPage} headers={headers}
        render={statement.data?.items.map((entry) => <tr key={entry.id}>
          <td>{businessDate(entry.postedAt, business.timeZone)}</td>
          <td>{sources[entry.source] ?? 'Other posting'}</td>
          <td>{entry.reference ?? '—'}</td>
          <td>{entry.description}</td>
          {kind === 'customer' && <td>{entry.branchName ?? '—'}</td>}
          <td className="numeric">{currency(entry.debit)}</td>
          <td className="numeric">{currency(entry.credit)}</td>
          <td className="numeric">{currency(entry.balance)}</td>
        </tr>)} />
    </article>}
  </section>
}
