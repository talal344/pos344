import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { endpoint, localDay, money, request, type Business, type Page } from './api'
import { decimalCost, TablePage, useCommandId } from './InventoryCommon'
import { ErrorNotice, Field, Modal } from './ui'

type Context = { token: string; business: Business }
type Kind = 'top_up' | 'spend' | 'return'
type Transaction = {
  id: string; branchId: string; branchName: string; transactionDate: string; kind: Kind;
  accountCode: string; accountName: string; amount: string; payee: string | null; note: string | null;
  journalId: string; reversesId: string | null; reversedById: string | null;
  reversalReason: string | null; recordedAt: string
}
type Balance = { branchId: string; branchName: string; balance: string }
type PettyCashPage = Page<Transaction> & { balances: Balance[] }
type Account = { code: string; name: string; expenseAllowed: boolean }
type PettyCashCommand = {
  branchId: string; transactionDate: string; kind: Kind; amount: string; note?: string
} & ({ tender: 'cash' | 'bank' } | { account: string; payee: string })

const path = 'accounting/petty-cash'
const kindLabels: Record<Kind, string> = { top_up: 'Top-up', spend: 'Spending', return: 'Return' }

export default function PettyCash({ token, business }: Context) {
  const cache = useQueryClient()
  const today = localDay(business.timeZone)
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [through, setThrough] = useState(today)
  const [branchId, setBranchId] = useState('')
  const [page, setPage] = useState(1)
  const [recording, setRecording] = useState<Kind>()
  const [reversing, setReversing] = useState<Transaction>()
  const [notice, setNotice] = useState('')
  const key = ['petty-cash', business.id]
  const filters = { from, through, ...(branchId && { branchId }) }
  const pettyCash = useQuery({
    queryKey: [...key, filters, page],
    queryFn: ({ signal }) => request<PettyCashPage>(token, endpoint(business.id, path, { ...filters, page }), { signal }),
  })
  const canWrite = business.permissions.includes('accounting.write')
  const refresh = () => cache.invalidateQueries({ queryKey: key })

  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Accounts</p>
        <h1>Petty cash</h1><p className="page-subtitle">Branch petty cash floats: top up, spend, and return cash.</p></div>
      {canWrite && <div className="flex flex-wrap gap-3">
        <button type="button" className="button" onClick={() => { setNotice(''); setRecording('return') }}>Return cash</button>
        <button type="button" className="button" onClick={() => { setNotice(''); setRecording('spend') }}>Record spending</button>
        <button type="button" className="button button-primary" onClick={() => { setNotice(''); setRecording('top_up') }}>Top up float</button>
      </div>}
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    <article className="card">
      <div className="card-heading"><div><h2>Float balances</h2>
        {pettyCash.isSuccess && <p>{pettyCash.data.balances.length === 0
          ? 'No branches yet.'
          : pettyCash.data.balances.map((balance) =>
            `${balance.branchName}: ${money(balance.balance, business.currency)}`).join(' · ')}</p>}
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
      <TablePage data={pettyCash.data} loading={pettyCash.isPending} error={pettyCash.error}
        retry={() => void pettyCash.refetch()} page={page} setPage={setPage}
        headers={['Date', 'Type', 'Category / account', 'Paid to', 'Branch', 'Amount', 'Status', 'Actions']}
        render={pettyCash.data?.items.map((entry) => <tr key={entry.id}>
          <td>{entry.transactionDate}</td>
          <td>{kindLabels[entry.kind]}</td>
          <td>{entry.accountCode} · {entry.accountName}</td>
          <td>{entry.payee ?? '—'}{entry.note && <><br /><small>{entry.note}</small></>}</td>
          <td>{entry.branchName}</td>
          <td className="numeric">{(entry.kind === 'top_up') !== Boolean(entry.reversesId) ? '+' : '−'}
            {money(entry.amount, business.currency)}</td>
          <td>{entry.reversesId ? `Reversal — ${entry.reversalReason}` : entry.reversedById ? 'Reversed' : 'Recorded'}</td>
          <td>{canWrite && !entry.reversesId && !entry.reversedById &&
            <button type="button" className="text-button" onClick={() => { setNotice(''); setReversing(entry) }}>Reverse</button>}</td>
        </tr>)} />
    </article>
    {recording && <RecordDialog token={token} business={business} kind={recording}
      close={() => setRecording(undefined)} refresh={refresh}
      onSaved={() => { setRecording(undefined); setPage(1); setNotice('Petty cash recorded.') }} />}
    {reversing && <ReverseDialog token={token} business={business} entry={reversing}
      close={() => setReversing(undefined)} refresh={refresh}
      onSaved={() => { setReversing(undefined); setNotice('Petty cash transaction reversed.') }} />}
  </section>
}

const dialogCopy: Record<Kind, { title: string; description: string; submit: string }> = {
  top_up: {
    title: 'Top up petty cash float',
    description: 'Cash or bank money moves into the branch petty cash float immediately.',
    submit: 'Top up float',
  },
  spend: {
    title: 'Record petty cash spending',
    description: 'Spending posts against the expense category and draws down the branch float.',
    submit: 'Record spending',
  },
  return: {
    title: 'Return petty cash',
    description: 'Float cash moves back to cash or bank immediately.',
    submit: 'Return cash',
  },
}

function RecordDialog({ token, business, kind, close, refresh, onSaved }: Context & {
  kind: Kind; close: () => void; refresh: () => Promise<unknown>; onSaved: () => void
}) {
  const today = localDay(business.timeZone)
  const [branchId, setBranchId] = useState(business.branches[0]?.id ?? '')
  const [transactionDate, setTransactionDate] = useState(today)
  const [account, setAccount] = useState('5270')
  const [tender, setTender] = useState<'cash' | 'bank'>('cash')
  const [amount, setAmount] = useState('')
  const [payee, setPayee] = useState('')
  const [note, setNote] = useState('')
  const commandId = useCommandId()
  const accounts = useQuery({
    queryKey: ['accounting-accounts', business.id],
    queryFn: ({ signal }) => request<Account[]>(token, endpoint(business.id, 'accounting/accounts'), { signal }),
    enabled: kind === 'spend',
  })
  const categories = accounts.isSuccess ? accounts.data.filter((item) => item.expenseAllowed) : []
  const save = useMutation({
    mutationFn: (body: PettyCashCommand) => request<{ id: string }>(token, endpoint(business.id, path), {
      method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
    }),
    onSuccess: async () => { await refresh(); onSaved() },
  })
  const ready = branchId && /[1-9]/.test(amount)
    && (kind !== 'spend' || (payee.trim() && categories.some((item) => item.code === account)))

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready && !save.isPending) save.mutate({
      branchId, transactionDate, kind, amount,
      ...(kind === 'spend' ? { account, payee: payee.trim() } : { tender }),
      ...(note.trim() && { note: note.trim() }),
    })
  }

  const copy = dialogCopy[kind]
  return <Modal title={copy.title} description={copy.description}
    onClose={close} closeDisabled={save.isPending}>
    <form onSubmit={submit}>
      <fieldset className="panel-notice flex flex-wrap gap-3" disabled={save.isPending}>
        <Field label="Branch"><select required value={branchId} onChange={(event) => setBranchId(event.target.value)}>
          {business.branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </select></Field>
        <Field label="Date"><input type="date" required max={today} value={transactionDate}
          onChange={(event) => setTransactionDate(event.target.value)} /></Field>
        {kind === 'spend'
          ? <Field label="Category"><select required value={account} onChange={(event) => setAccount(event.target.value)}>
            {categories.map((item) => <option key={item.code} value={item.code}>{item.code} · {item.name}</option>)}
          </select></Field>
          : <Field label={kind === 'top_up' ? 'Taken from' : 'Returned to'}>
            <select value={tender} onChange={(event) => setTender(event.target.value as 'cash' | 'bank')}>
              <option value="cash">Cash</option><option value="bank">Bank</option>
            </select></Field>}
        <Field label={`Amount (${business.currency})`}><input required inputMode="decimal" pattern={decimalCost}
          maxLength={16} value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
        {kind === 'spend' && <Field label="Paid to"><input required maxLength={120} value={payee}
          onChange={(event) => setPayee(event.target.value)} /></Field>}
        <Field label="Note (optional)"><input maxLength={250} value={note}
          onChange={(event) => setNote(event.target.value)} /></Field>
      </fieldset>
      {accounts.isError && <div className="panel-notice"><ErrorNotice error={accounts.error} /></div>}
      {save.isError && <div className="panel-notice"><ErrorNotice error={save.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" onClick={close} disabled={save.isPending}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!ready || save.isPending}>
          {save.isPending ? 'Recording…' : copy.submit}
        </button>
      </div>
    </form>
  </Modal>
}

function ReverseDialog({ token, business, entry, close, refresh, onSaved }: Context & {
  entry: Transaction; close: () => void; refresh: () => Promise<unknown>; onSaved: () => void
}) {
  const today = localDay(business.timeZone)
  const [transactionDate, setTransactionDate] = useState(today)
  const [reason, setReason] = useState('')
  const commandId = useCommandId()
  const reverse = useMutation({
    mutationFn: (body: { transactionDate: string; reason: string }) =>
      request<{ id: string }>(token, endpoint(business.id, `${path}/${entry.id}/reverse`), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      }),
    onSuccess: async () => { await refresh(); onSaved() },
  })

  return <Modal title="Reverse petty cash transaction"
    description={`${kindLabels[entry.kind]} · ${money(entry.amount, business.currency)} on ${entry.transactionDate} at ${entry.branchName}. The original stays in history.`}
    onClose={close} closeDisabled={reverse.isPending}>
    <form onSubmit={(event) => {
      event.preventDefault()
      if (reason.trim() && !reverse.isPending) reverse.mutate({ transactionDate, reason: reason.trim() })
    }}>
      <fieldset className="panel-notice flex flex-wrap gap-3" disabled={reverse.isPending}>
        <Field label="Reversal date"><input type="date" required min={entry.transactionDate} max={today} value={transactionDate}
          onChange={(event) => setTransactionDate(event.target.value)} /></Field>
        <Field label="Reason for reversal"><textarea required maxLength={250} value={reason}
          onChange={(event) => setReason(event.target.value)} /></Field>
      </fieldset>
      {reverse.isError && <div className="panel-notice"><ErrorNotice error={reverse.error} /></div>}
      <div className="modal-actions">
        <button type="button" className="button" disabled={reverse.isPending} onClick={close}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!reason.trim() || reverse.isPending}>
          {reverse.isPending ? 'Reversing…' : 'Reverse transaction'}
        </button>
      </div>
    </form>
  </Modal>
}
