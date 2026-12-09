import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { businessDate, endpoint, money, request, type Page, type WorkspaceScope } from './api'
import { decimalCost, TablePage, useCommandId } from './InventoryCommon'
import { ErrorNotice, Field, Modal, Skeleton } from './ui'

type Direction = 'in' | 'out'
type Shift = { id: string; label: string; expected: string; closedAt: string | null; cashierId: string }
type Transfer = { id: string; direction: Direction; amount: string; reason: string; createdAt: string; reversesId: string | null; reversed: boolean }
type Context = { token: string; scope: WorkspaceScope }
type ShiftContext = Context & { shift: Shift }
const labels = { in: 'Cash in', out: 'Cash out' }

const transferPath = (businessId: string, shiftId: string) => endpoint(businessId, `cash-registers/shifts/${shiftId}/transfers`)

function usePostTransfer({ token, scope: { business }, shift }: ShiftContext) {
  const client = useQueryClient()
  const commandId = useCommandId()
  const [attempt, setAttempt] = useState(0)
  const url = transferPath(business.id, shift.id)
  return useMutation({
    mutationFn: ({ reversal, ...body }: { reversal?: string; direction?: Direction; amount?: string; reason: string }) => request<Transfer>(
      token, reversal ? `${url}/${reversal}/reverse` : url, { method: 'POST',
        body: JSON.stringify({ ...body, clientId: commandId({ attempt, reversal, ...body }) }) }),
    onSuccess: async () => {
      setAttempt((value) => value + 1)
      await Promise.all(['cash-registers', 'accounting', 'cash-reserve'].map((key) => client.invalidateQueries({ queryKey: [key, business.id] })))
    },
  })
}

export default function CashTransfers({ token, scope, userId, direction }: Context & { userId: string; direction: Direction }) {
  const { business, branch } = scope
  const filters = { active: 'true', mine: 'true' }
  const result = useQuery({
    queryKey: ['cash-registers', business.id, branch.id, 1, filters],
    queryFn: ({ signal }) => request<Page<Shift>>(token, endpoint(business.id, 'cash-registers/shifts', {
      branchId: branch.id, page: 1, ...filters,
    }), { signal }),
  })
  const shift = result.data?.items[0]
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ReceiptText size={14} /> Sales <span>/</span> Cash Register</p>
      <h1>{labels[direction]}</h1><p className="page-subtitle">{branch.name}</p></div></div>
    {result.isPending && <Skeleton className="table-skeleton" />}
    {result.isError && <ErrorNotice error={result.error} retry={() => void result.refetch()} />}
    {result.isSuccess && !shift && <p className="notice">Open a register in this branch to record a drawer transfer.</p>}
    {shift && <>
      <TransferForm key={shift.id} token={token} scope={scope} shift={shift} direction={direction} />
      <article className="card"><div className="card-heading"><h2>Drawer transfer history</h2></div>
        <TransferHistory key={shift.id} token={token} scope={scope} shift={shift} userId={userId} />
      </article>
    </>}
  </section>
}

function TransferForm({ direction, ...props }: ShiftContext & { direction: Direction }) {
  const { shift, scope: { business } } = props
  const post = usePostTransfer(props)
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  return <article className="card">
    <div className="card-heading"><div><h2>{shift.label}</h2>
      <p>Expected drawer cash {money(shift.expected, business.currency)}</p></div></div>
    <div className="panel-notice space-y-3">
      <p>{direction === 'in' ? 'Move cash from the reserve into this drawer.' : 'Move cash from this drawer to the reserve.'}</p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault()
        if (post.isPending) return
        post.mutate({ direction, amount, reason: reason.trim() }, { onSuccess: () => { setAmount(''); setReason('') } })
      }}>
        <Field label={`Amount (${business.currency})`}><input required inputMode="decimal" pattern={decimalCost}
          maxLength={15} value={amount} onChange={(event) => setAmount(event.target.value)} disabled={post.isPending} /></Field>
        <Field label="Reason"><input required maxLength={250} value={reason} onChange={(event) => setReason(event.target.value)} disabled={post.isPending} /></Field>
        <button type="submit" className="button button-primary" disabled={post.isPending || !reason.trim() || !/[1-9]/.test(amount)}>
          {post.isPending ? 'Recording…' : `Record ${labels[direction].toLowerCase()}`}
        </button>
      </form>
      {post.isError && <ErrorNotice error={post.error} />}
      {post.isSuccess && <p role="status">{labels[direction]} recorded.</p>}
    </div>
  </article>
}

export function CashTransferDialog({ close, ...props }: ShiftContext & { userId: string; close: () => void }) {
  return <Modal title="Drawer cash movements" description={props.shift.label} className="receipt-dialog" onClose={close}>
    <TransferHistory {...props} />
  </Modal>
}

function TransferHistory({ userId, ...props }: ShiftContext & { userId: string }) {
  const { token, scope: { business }, shift } = props
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Transfer>()
  const [reason, setReason] = useState('')
  const post = usePostTransfer(props)
  const history = useQuery({
    queryKey: ['cash-registers', business.id, 'transfers', shift.id, page],
    queryFn: ({ signal }) => request<Page<Transfer>>(token, `${transferPath(business.id, shift.id)}?page=${page}`, { signal }),
  })
  const canReverse = !shift.closedAt && shift.cashierId === userId && business.permissions.includes('cash.register')
  return <>
    <TablePage data={history.data} loading={history.isPending} error={history.error} retry={() => void history.refetch()} page={page}
      setPage={setPage} headers={['Recorded', 'Movement', 'Amount', 'Reason', 'Status']}
      render={history.data?.items.map((transfer) => <tr key={transfer.id}>
        <td>{businessDate(transfer.createdAt, business.timeZone)}</td><td>{labels[transfer.direction]}</td>
        <td className="numeric">{money(transfer.amount, business.currency)}</td><td>{transfer.reason}</td>
        <td>{transfer.reversesId ? 'Reversal' : transfer.reversed ? 'Reversed'
          : canReverse ? <button type="button" className="text-button" disabled={post.isPending} onClick={() => {
            post.reset()
            setReason('')
            setSelected(transfer)
          }}>Reverse transfer</button> : 'Posted'}</td>
      </tr>)} />
    {selected && canReverse && <form className="panel-notice space-y-3" onSubmit={(event) => {
      event.preventDefault()
      if (!reason.trim() || post.isPending) return
      post.mutate({ reversal: selected.id, reason: reason.trim() }, { onSuccess: () => { setSelected(undefined); setPage(1) } })
    }}>
      <p>Reverse {labels[selected.direction].toLowerCase()} of {money(selected.amount, business.currency)}.</p>
      <Field label="Reversal reason"><input required maxLength={250} value={reason} onChange={(event) => setReason(event.target.value)} disabled={post.isPending} /></Field>
      {post.isError && <ErrorNotice error={post.error} />}
      <div className="flex gap-2"><button type="button" className="button" disabled={post.isPending} onClick={() => setSelected(undefined)}>Cancel</button>
        <button type="submit" className="button button-primary" disabled={post.isPending || !reason.trim()}>Post reversal</button></div>
    </form>}
    {post.isSuccess && <p className="panel-notice" role="status">Reversal recorded.</p>}
  </>
}
