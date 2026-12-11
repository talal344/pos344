import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { endpoint, localDay, money, request, type Business, type Page } from './api'
import { decimalCost, TablePage, useCommandId } from './InventoryCommon'
import { ErrorNotice, Field, Modal } from './ui'

type Context = { token: string; business: Business }
type Expense = {
  id: string; branchId: string; branchName: string; expenseDate: string; accountCode: string; accountName: string;
  paidFrom: 'cash' | 'bank'; amount: string; payee: string; note: string | null; journalId: string;
  reversesId: string | null; reversedById: string | null; reversalReason: string | null; recordedAt: string
}
type ExpensePage = Page<Expense> & { netTotal: string }
type Account = { code: string; name: string; expenseAllowed: boolean }
type ExpenseCommand = {
  branchId: string; expenseDate: string; account: string; paidFrom: 'cash' | 'bank';
  amount: string; payee: string; note?: string
}

const path = 'accounting/expenses'

export default function Expenses({ token, business }: Context) {
  const cache = useQueryClient()
  const today = localDay(business.timeZone)
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [through, setThrough] = useState(today)
  const [branchId, setBranchId] = useState('')
  const [page, setPage] = useState(1)
  const [recording, setRecording] = useState(false)
  const [reversing, setReversing] = useState<Expense>()
  const [notice, setNotice] = useState('')
  const key = ['expenses', business.id]
  const filters = { from, through, ...(branchId && { branchId }) }
  const expenses = useQuery({
    queryKey: [...key, filters, page],
    queryFn: ({ signal }) => request<ExpensePage>(token, endpoint(business.id, path, { ...filters, page }), { signal }),
  })
  const canWrite = business.permissions.includes('accounting.write')
  const refresh = () => cache.invalidateQueries({ queryKey: key })

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounts</p>
        <h1>Expense management</h1><p className="page-subtitle">Record shop expenses paid from cash or bank.</p></div>
      {canWrite && <button type="button" className="button button-primary" onClick={() => {
        setNotice('')
        setRecording(true)
      }}>Record expense</button>}
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    <article className="card">
      <div className="card-heading"><div><h2>Expenses</h2>
        {expenses.isSuccess && <p>Net expenses for this period: {money(expenses.data.netTotal, business.currency)}.</p>}
      </div></div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => event.preventDefault()}>
        <Field label="From"><input type="date" required max={through} value={from}
          onChange={(event) => { setFrom(event.target.value); setPage(1) }} /></Field>
        <Field label="Through"><input type="date" required min={from} max={today} value={through}
          onChange={(event) => { setThrough(event.target.value); setPage(1) }} /></Field>
        <Field label="Branch"><select value={branchId} onChange={(event) => { setBranchId(event.target.value); setPage(1) }}>
          <option value="">All branches</option>
          {business.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select></Field>
      </form>
      <TablePage data={expenses.data} loading={expenses.isPending} error={expenses.error}
        retry={() => void expenses.refetch()} page={page} setPage={setPage}
        headers={['Date', 'Category', 'Payee', 'Branch', 'Paid from', 'Amount', 'Status', 'Actions']}
        render={expenses.data?.items.map((expense) => <tr key={expense.id}>
          <td>{expense.expenseDate}</td>
          <td>{expense.accountCode} · {expense.accountName}</td>
          <td>{expense.payee}{expense.note && <><br /><small>{expense.note}</small></>}</td>
          <td>{expense.branchName}</td>
          <td>{expense.paidFrom === 'cash' ? 'Cash' : 'Bank'}</td>
          <td className="numeric">{expense.reversesId ? '−' : ''}{money(expense.amount, business.currency)}</td>
          <td>{expense.reversesId ? `Reversal — ${expense.reversalReason}` : expense.reversedById ? 'Reversed' : 'Recorded'}</td>
          <td>{canWrite && !expense.reversesId && !expense.reversedById &&
            <button type="button" className="text-button" onClick={() => { setNotice(''); setReversing(expense) }}>Reverse</button>}</td>
        </tr>)} />
    </article>
    {recording && <RecordDialog token={token} business={business} close={() => setRecording(false)} refresh={refresh}
      onSaved={() => { setRecording(false); setPage(1); setNotice('Expense recorded.') }} />}
    {reversing && <ReverseDialog token={token} business={business} expense={reversing}
      close={() => setReversing(undefined)} refresh={refresh}
      onSaved={() => { setReversing(undefined); setNotice('Expense reversed.') }} />}
  </section>
}

function RecordDialog({ token, business, close, refresh, onSaved }: Context & {
  close: () => void; refresh: () => Promise<unknown>; onSaved: () => void
}) {
  const today = localDay(business.timeZone)
  const [branchId, setBranchId] = useState(business.branches[0]?.id ?? '')
  const [expenseDate, setExpenseDate] = useState(today)
  const [account, setAccount] = useState('5200')
  const [paidFrom, setPaidFrom] = useState<'cash' | 'bank'>('cash')
  const [amount, setAmount] = useState('')
  const [payee, setPayee] = useState('')
  const [note, setNote] = useState('')
  const commandId = useCommandId()
  const accounts = useQuery({
    queryKey: ['accounting-accounts', business.id],
    queryFn: ({ signal }) => request<Account[]>(token, endpoint(business.id, 'accounting/accounts'), { signal }),
  })
  const categories = accounts.isSuccess ? accounts.data.filter((item) => item.expenseAllowed) : []
  const save = useMutation({
    mutationFn: (body: ExpenseCommand) => request<{ id: string }>(token, endpoint(business.id, path), {
      method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
    }),
    onSuccess: async () => { await refresh(); onSaved() },
  })
  const ready = branchId && payee.trim() && /[1-9]/.test(amount) && categories.some((item) => item.code === account)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready && !save.isPending) save.mutate({
      branchId, expenseDate, account, paidFrom, amount, payee: payee.trim(),
      ...(note.trim() && { note: note.trim() }),
    })
  }

  return <Modal title="Record expense" description="The expense posts to the ledger against cash or bank immediately."
    onClose={close} closeDisabled={save.isPending}>
    <form onSubmit={submit}>
      <fieldset className="panel-notice flex flex-wrap gap-3" disabled={save.isPending}>
        <Field label="Branch"><select required value={branchId} onChange={(event) => setBranchId(event.target.value)}>
          {business.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select></Field>
        <Field label="Expense date"><input type="date" required max={today} value={expenseDate}
          onChange={(event) => setExpenseDate(event.target.value)} /></Field>
        <Field label="Category"><select required value={account} onChange={(event) => setAccount(event.target.value)}>
          {categories.map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
        </select></Field>
        <Field label="Paid from"><select value={paidFrom} onChange={(event) => setPaidFrom(event.target.value as 'cash' | 'bank')}>
          <option value="cash">Cash</option><option value="bank">Bank</option>
        </select></Field>
        <Field label={`Amount (${business.currency})`}><input required inputMode="decimal" pattern={decimalCost}
          maxLength={16} value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
        <Field label="Paid to"><input required maxLength={120} value={payee}
          onChange={(event) => setPayee(event.target.value)} /></Field>
        <Field label="Note (optional)"><input maxLength={250} value={note}
          onChange={(event) => setNote(event.target.value)} /></Field>
      </fieldset>
      {accounts.isError && <div className="panel-notice"><ErrorNotice error={accounts.error} /></div>}
      {save.isError && <div className="panel-notice"><ErrorNotice error={save.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={close} disabled={save.isPending}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!ready || save.isPending}>
          {save.isPending ? 'Recording…' : 'Record expense'}
        </button>
      </div>
    </form>
  </Modal>
}

function ReverseDialog({ token, business, expense, close, refresh, onSaved }: Context & {
  expense: Expense; close: () => void; refresh: () => Promise<unknown>; onSaved: () => void
}) {
  const today = localDay(business.timeZone)
  const [expenseDate, setExpenseDate] = useState(today)
  const [reason, setReason] = useState('')
  const commandId = useCommandId()
  const reverse = useMutation({
    mutationFn: (body: { expenseDate: string; reason: string }) =>
      request<{ id: string }>(token, endpoint(business.id, `${path}/${expense.id}/reverse`), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      }),
    onSuccess: async () => { await refresh(); onSaved() },
  })

  return <Modal title="Reverse expense"
    description={`${expense.accountName} · ${money(expense.amount, business.currency)} paid to ${expense.payee} on ${expense.expenseDate}. The original stays in history.`}
    onClose={close} closeDisabled={reverse.isPending}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (reason.trim() && !reverse.isPending) reverse.mutate({ expenseDate, reason: reason.trim() })
    }}>
      <fieldset className="panel-notice flex flex-wrap gap-3" disabled={reverse.isPending}>
        <Field label="Reversal date"><input type="date" required min={expense.expenseDate} max={today} value={expenseDate}
          onChange={(event) => setExpenseDate(event.target.value)} /></Field>
        <Field label="Reason for reversal"><textarea required maxLength={250} value={reason}
          onChange={(event) => setReason(event.target.value)} /></Field>
      </fieldset>
      {reverse.isError && <div className="panel-notice"><ErrorNotice error={reverse.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" disabled={reverse.isPending} onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!reason.trim() || reverse.isPending}>
          {reverse.isPending ? 'Reversing…' : 'Reverse expense'}
        </button>
      </div>
    </form>
  </Modal>
}
