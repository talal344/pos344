import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { endpoint, localDay, money, request, type Business } from './api'
import { decimalCost, useCommandId } from './InventoryCommon'
import { ErrorNotice, Field, Modal, Skeleton } from './ui'

type Account = { code: string; name: string; manualPostingAllowed: boolean }
type Line = { id: string; account: string; side: 'debit' | 'credit'; amount: string }
export type ReversalTarget = { id: string; description: string; postingDate: string }
type Props = { token: string; business: Business; reversal?: ReversalTarget; close: () => void;
  onSaved: (id: string, postingDate: string) => void }

const newLine = (side: Line['side']): Line => ({ id: crypto.randomUUID(), account: '', side, amount: '' })
const amountPattern = new RegExp(`^${decimalCost}$`)

function minorUnits(value: string) {
  if (!amountPattern.test(value)) return 0n
  const [whole = '', fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(2, '0'))
}

export default function ManualJournalDialog({ token, business, reversal, close, onSaved }: Props) {
  const [lines, setLines] = useState(() => [newLine('debit'), newLine('credit')])
  const [postingDate, setPostingDate] = useState(() => localDay(business.timeZone))
  const [memo, setMemo] = useState('')
  const commandId = useCommandId()
  const client = useQueryClient()
  const accounts = useQuery({
    queryKey: ['accounting', business.id, 'accounts'],
    queryFn: ({ signal }) => request<Account[]>(token, endpoint(business.id, 'accounting/accounts'), { signal }),
    enabled: !reversal,
  })
  const post = useMutation({
    mutationFn: (body: object) => request<{ id: string }>(token, endpoint(business.id,
      reversal ? `accounting/journals/${reversal.id}/reverse` : 'accounting/journals'), {
      method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
    }),
    onSuccess: async ({ id }) => {
      await client.invalidateQueries({ queryKey: ['accounting', business.id] })
      onSaved(id, postingDate)
    },
  })

  const allowed = accounts.isSuccess ? accounts.data.filter((account) => account.manualPostingAllowed) : []
  const totals = { debit: 0n, credit: 0n }
  for (const line of lines) totals[line.side] += minorUnits(line.amount)
  const balanced = totals.debit > 0n && totals.debit === totals.credit
  const validLines = balanced && lines.every((line) => allowed.some(({ code }) => code === line.account) && minorUnits(line.amount) > 0n)
  const today = localDay(business.timeZone)
  const validDate = postingDate >= (reversal?.postingDate ?? '0001-01-01') && postingDate <= today
  const canSubmit = !post.isPending && Boolean(memo.trim()) && validDate && (Boolean(reversal) || validLines)
  const format = (total: bigint) => money(`${total / 100n}.${String(total % 100n).padStart(2, '0')}`, business.currency)

  function updateLine(id: string, fields: Partial<Omit<Line, 'id'>>) {
    setLines((current) => current.map((line) => line.id === id ? { ...line, ...fields } : line))
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    if (reversal) {
      post.mutate({ postingDate, reason: memo.trim() })
    } else {
      post.mutate({ postingDate, description: memo.trim(), lines: lines.map(({ account, side, amount }) => ({
        account, debit: side === 'debit' ? amount : '0', credit: side === 'credit' ? amount : '0',
      })) })
    }
  }

  return <Modal title={reversal ? 'Reverse manual journal' : 'New manual journal'} onClose={close}
    closeDisabled={post.isPending} className={reversal ? '' : 'receipt-dialog'} description={reversal ?
      `Post an opposite entry for “${reversal.description}”.` : 'Choose a posting date and enter equal debit and credit totals.'}>
    <form onSubmit={submit}>
      <fieldset className="panel-notice space-y-3" disabled={post.isPending}>
        <div className="form-grid">
          <Field label="Posting date"><input type="date" required value={postingDate} min={reversal?.postingDate ?? '0001-01-01'} max={today}
            onChange={(event) => setPostingDate(event.target.value)} /></Field>
          <Field label={reversal ? 'Reason for reversal' : 'Description'}><input required maxLength={250} value={memo}
            onChange={(event) => setMemo(event.target.value)} /></Field>
        </div>
        {!reversal && accounts.isPending && <Skeleton className="table-skeleton" />}
        {!reversal && accounts.isError && <ErrorNotice error={accounts.error} retry={() => void accounts.refetch()} />}
        {!reversal && accounts.isSuccess && <>
          <div className="space-y-3" role="group" aria-label="Journal lines">
            {lines.map((line, index) => <div className="flex flex-wrap items-end gap-3" key={line.id}>
              <Field label={`Account ${index + 1}`}><select required value={line.account}
                onChange={(event) => updateLine(line.id, { account: event.target.value })}>
                <option value="">Select account</option>{allowed.map((account) =>
                  <option key={account.code} value={account.code}>{account.code} · {account.name}</option>)}
              </select></Field>
              <Field label={`Side ${index + 1}`}><select value={line.side} onChange={(event) =>
                updateLine(line.id, { side: event.target.value === 'credit' ? 'credit' : 'debit' })}>
                <option value="debit">Debit</option><option value="credit">Credit</option>
              </select></Field>
              <Field label={`Amount ${index + 1} (${business.currency})`}><input required inputMode="decimal" pattern={decimalCost}
                maxLength={15} value={line.amount} onChange={(event) => updateLine(line.id, { amount: event.target.value })} /></Field>
              {lines.length > 2 && <button type="button" className="button" aria-label={`Remove line ${index + 1}`}
                onClick={() => setLines((current) => current.filter(({ id }) => id !== line.id))}>Remove</button>}
            </div>)}
          </div>
          <button type="button" className="button" disabled={lines.length >= 50}
            onClick={() => setLines([...lines, newLine('debit')])}>Add line</button>
          <dl className="flex flex-wrap gap-6" aria-label="Journal totals" aria-live="polite">
            <div><dt>Total debits</dt><dd className="font-semibold">{format(totals.debit)}</dd></div>
            <div><dt>Total credits</dt><dd className="font-semibold">{format(totals.credit)}</dd></div>
          </dl>
          {!balanced && (totals.debit > 0n || totals.credit > 0n) && <p>Debit and credit totals must match.</p>}
        </>}
        {post.isError && <ErrorNotice error={post.error} />}
      </fieldset>
      <div className="modal-actions">
        <button type="button" className="button" onClick={close} disabled={post.isPending}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={!canSubmit}>{post.isPending ? 'Posting…' :
          reversal ? 'Post reversal' : 'Post journal'}</button>
      </div>
    </form>
  </Modal>
}
