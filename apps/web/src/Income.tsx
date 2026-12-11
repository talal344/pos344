import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { endpoint, localDay, money, request, type Business, type Page } from './api'
import { decimalCost, TablePage, useCommandId } from './InventoryCommon'
import { ErrorNotice, Field, Modal } from './ui'

type Context = { token: string; business: Business }
type Income = {
  id: string; branchId: string; branchName: string; incomeDate: string; accountCode: string; accountName: string;
  receivedInto: 'cash' | 'bank'; amount: string; payer: string; note: string | null; journalId: string;
  reversesId: string | null; reversedById: string | null; reversalReason: string | null; recordedAt: string
}
type IncomePage = Page<Income> & { netTotal: string }
type Account = { code: string; name: string; incomeAllowed: boolean }
type IncomeCommand = {
  branchId: string; incomeDate: string; account: string; receivedInto: 'cash' | 'bank';
  amount: string; payer: string; note?: string
}

const path = 'accounting/income'

export default function Income({ token, business }: Context) {
  const cache = useQueryClient()
  const today = localDay(business.timeZone)
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [through, setThrough] = useState(today)
  const [branchId, setBranchId] = useState('')
  const [page, setPage] = useState(1)
  const [recording, setRecording] = useState(false)
  const [reversing, setReversing] = useState<Income>()
  const [notice, setNotice] = useState('')
  const key = ['income', business.id]
  const filters = { from, through, ...(branchId && { branchId }) }
  const income = useQuery({
    queryKey: [...key, filters, page],
    queryFn: ({ signal }) => request<IncomePage>(token, endpoint(business.id, path, { ...filters, page }), { signal }),
  })
  const canWrite = business.permissions.includes('accounting.write')
  const refresh = () => cache.invalidateQueries({ queryKey: key })

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounts</p>
        <h1>Income management</h1><p className="page-subtitle">Record other income received into cash or bank.</p></div>
      {canWrite && <button type="button" className="button button-primary" onClick={() => {
        setNotice('')
        setRecording(true)
      }}>Record income</button>}
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    <article className="card">
      <div className="card-heading"><div><h2>Income</h2>
        {income.isSuccess && <p>Net income for this period: {money(income.data.netTotal, business.currency)}.</p>}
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
      <TablePage data={income.data} loading={income.isPending} error={income.error}
        retry={() => void income.refetch()} page={page} setPage={setPage}
        headers={['Date', 'Category', 'Received from', 'Branch', 'Received into', 'Amount', 'Status', 'Actions']}
        render={income.data?.items.map((entry) => <tr key={entry.id}>
          <td>{entry.incomeDate}</td>
          <td>{entry.accountCode} · {entry.accountName}</td>
          <td>{entry.payer}{entry.note && <><br /><small>{entry.note}</small></>}</td>
          <td>{entry.branchName}</td>
          <td>{entry.receivedInto === 'cash' ? 'Cash' : 'Bank'}</td>
          <td className="numeric">{entry.reversesId ? '−' : ''}{money(entry.amount, business.currency)}</td>
          <td>{entry.reversesId ? `Reversal — ${entry.reversalReason}` : entry.reversedById ? 'Reversed' : 'Recorded'}</td>
          <td>{canWrite && !entry.reversesId && !entry.reversedById &&
            <button type="button" className="text-button" onClick={() => { setNotice(''); setReversing(entry) }}>Reverse</button>}</td>
        </tr>)} />
    </article>
    {recording && <RecordDialog token={token} business={business} close={() => setRecording(false)} refresh={refresh}
      onSaved={() => { setRecording(false); setPage(1); setNotice('Income recorded.') }} />}
    {reversing && <ReverseDialog token={token} business={business} entry={reversing}
      close={() => setReversing(undefined)} refresh={refresh}
      onSaved={() => { setReversing(undefined); setNotice('Income reversed.') }} />}
  </section>
}

function RecordDialog({ token, business, close, refresh, onSaved }: Context & {
  close: () => void; refresh: () => Promise<unknown>; onSaved: () => void
}) {
  const today = localDay(business.timeZone)
  const [branchId, setBranchId] = useState(business.branches[0]?.id ?? '')
  const [incomeDate, setIncomeDate] = useState(today)
  const [account, setAccount] = useState('4200')
  const [receivedInto, setReceivedInto] = useState<'cash' | 'bank'>('cash')
  const [amount, setAmount] = useState('')
  const [payer, setPayer] = useState('')
  const [note, setNote] = useState('')
  const commandId = useCommandId()
  const accounts = useQuery({
    queryKey: ['accounting-accounts', business.id],
    queryFn: ({ signal }) => request<Account[]>(token, endpoint(business.id, 'accounting/accounts'), { signal }),
  })
  const categories = accounts.isSuccess ? accounts.data.filter((item) => item.incomeAllowed) : []
  const save = useMutation({
    mutationFn: (body: IncomeCommand) => request<{ id: string }>(token, endpoint(business.id, path), {
      method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
    }),
    onSuccess: async () => { await refresh(); onSaved() },
  })
  const ready = branchId && payer.trim() && /[1-9]/.test(amount) && categories.some((item) => item.code === account)

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready && !save.isPending) save.mutate({
      branchId, incomeDate, account, receivedInto, amount, payer: payer.trim(),
      ...(note.trim() && { note: note.trim() }),
    })
  }

  return <Modal title="Record income" description="The income posts to the ledger against cash or bank immediately."
    onClose={close} closeDisabled={save.isPending}>
    <form onSubmit={submit}>
      <fieldset className="panel-notice flex flex-wrap gap-3" disabled={save.isPending}>
        <Field label="Branch"><select required value={branchId} onChange={(event) => setBranchId(event.target.value)}>
          {business.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select></Field>
        <Field label="Income date"><input type="date" required max={today} value={incomeDate}
          onChange={(event) => setIncomeDate(event.target.value)} /></Field>
        <Field label="Category"><select required value={account} onChange={(event) => setAccount(event.target.value)}>
          {categories.map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
        </select></Field>
        <Field label="Received into"><select value={receivedInto} onChange={(event) => setReceivedInto(event.target.value as 'cash' | 'bank')}>
          <option value="cash">Cash</option><option value="bank">Bank</option>
        </select></Field>
        <Field label={`Amount (${business.currency})`}><input required inputMode="decimal" pattern={decimalCost}
          maxLength={16} value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
        <Field label="Received from"><input required maxLength={120} value={payer}
          onChange={(event) => setPayer(event.target.value)} /></Field>
        <Field label="Note (optional)"><input maxLength={250} value={note}
          onChange={(event) => setNote(event.target.value)} /></Field>
      </fieldset>
      {accounts.isError && <div className="panel-notice"><ErrorNotice error={accounts.error} /></div>}
      {save.isError && <div className="panel-notice"><ErrorNotice error={save.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={close} disabled={save.isPending}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!ready || save.isPending}>
          {save.isPending ? 'Recording…' : 'Record income'}
        </button>
      </div>
    </form>
  </Modal>
}

function ReverseDialog({ token, business, entry, close, refresh, onSaved }: Context & {
  entry: Income; close: () => void; refresh: () => Promise<unknown>; onSaved: () => void
}) {
  const today = localDay(business.timeZone)
  const [incomeDate, setIncomeDate] = useState(today)
  const [reason, setReason] = useState('')
  const commandId = useCommandId()
  const reverse = useMutation({
    mutationFn: (body: { incomeDate: string; reason: string }) =>
      request<{ id: string }>(token, endpoint(business.id, `${path}/${entry.id}/reverse`), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      }),
    onSuccess: async () => { await refresh(); onSaved() },
  })

  return <Modal title="Reverse income"
    description={`${entry.accountName} · ${money(entry.amount, business.currency)} received from ${entry.payer} on ${entry.incomeDate}. The original stays in history.`}
    onClose={close} closeDisabled={reverse.isPending}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (reason.trim() && !reverse.isPending) reverse.mutate({ incomeDate, reason: reason.trim() })
    }}>
      <fieldset className="panel-notice flex flex-wrap gap-3" disabled={reverse.isPending}>
        <Field label="Reversal date"><input type="date" required min={entry.incomeDate} max={today} value={incomeDate}
          onChange={(event) => setIncomeDate(event.target.value)} /></Field>
        <Field label="Reason for reversal"><textarea required maxLength={250} value={reason}
          onChange={(event) => setReason(event.target.value)} /></Field>
      </fieldset>
      {reverse.isError && <div className="panel-notice"><ErrorNotice error={reverse.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" disabled={reverse.isPending} onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!reason.trim() || reverse.isPending}>
          {reverse.isPending ? 'Reversing…' : 'Reverse income'}
        </button>
      </div>
    </form>
  </Modal>
}
