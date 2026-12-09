import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ReceiptText } from 'lucide-react'
import { CashTransferDialog } from './CashTransfers'
import { businessDate, endpoint, localDay, money, request, type Page, type WorkspaceScope } from './api'
import { decimalCost, TablePage, useCommandId } from './InventoryCommon'
import { ErrorNotice, Field, Modal, Status } from './ui'

type Shift = { id: string; label: string; cashierId: string; opening: string; received: string; refunded: string; cashIn: string; cashOut: string; expected: string;
  counted: string | null; variance: string | null; openedAt: string; closedAt: string | null }
type Props = { token: string; scope: WorkspaceScope; userId: string;
  view?: 'cash-registers' | 'register-open' | 'register-close' | 'register-active' | 'register-report' }
const registerTitles = {
  'cash-registers': 'Cash registers', 'register-open': 'Open register', 'register-close': 'Close register',
  'register-active': 'Active sessions', 'register-report': 'Daily closing report',
}

export default function CashRegisters({ token, scope, userId, view = 'cash-registers' }: Props) {
  const { business, branch } = scope
  const [page, setPage] = useState(1)
  const [action, setAction] = useState<'open' | Shift | undefined>(view === 'register-open' ? 'open' : undefined)
  const [history, setHistory] = useState<Shift>()
  const [closedOn, setClosedOn] = useState(() => localDay(business.timeZone))
  const filters = {
    active: view === 'register-active' || view === 'register-close' ? 'true' : undefined,
    mine: view === 'register-close' ? 'true' : undefined,
    closedOn: view === 'register-report' ? closedOn : undefined,
  }
  const result = useQuery({
    queryKey: ['cash-registers', business.id, branch.id, page, filters],
    queryFn: ({ signal }) => request<Page<Shift> & { hasOpenShift: boolean }>(
      token, endpoint(business.id, 'cash-registers/shifts', { branchId: branch.id, page, ...filters }), { signal }),
  })
  const canUseDrawer = business.permissions.includes('cash.register')
  const format = (value: string | null) => value === null ? '—' : money(value, business.currency)
  return <section className="page">
    <div className="page-heading">
      <div><p className="breadcrumb"><ReceiptText size={14} /> Sales <span>/</span> Cash</p><h1>{registerTitles[view]}</h1><p className="page-subtitle">{branch.name}</p></div>
      {canUseDrawer && (view === 'cash-registers' || view === 'register-open') && <button type="button" className="button button-primary" disabled={!result.isSuccess || result.data.hasOpenShift}
        onClick={() => setAction('open')}>Open cash register</button>}
    </div>
    {view === 'register-open' && result.data?.hasOpenShift && <p className="notice" role="status">You already have an open shift in this branch.</p>}
    <article className="card">
      {view === 'register-report' && <div className="table-toolbar"><Field label="Closing date">
        <input type="date" required value={closedOn} onChange={(event) => {
          if (event.target.value) { setClosedOn(event.target.value); setPage(1) }
        }} />
      </Field></div>}
      <div className="card-heading"><div><h2>Register shifts</h2><p>Sales, refunds, drawer transfers and closing counts for this branch.</p></div></div>
      <TablePage data={result.data} loading={result.isPending} error={result.error} retry={() => void result.refetch()}
        page={page} setPage={setPage} headers={['Drawer', 'Opened', 'Opening cash', 'Sales', 'Refunds', 'Cash in', 'Cash out', 'Expected', 'Counted', 'Variance', 'Status']}
        render={result.data?.items.map((shift) => <tr key={shift.id}>
          <td><button type="button" className="text-button" aria-label={`Cash movements for ${shift.label}`} onClick={() => setHistory(shift)}>{shift.label}</button>{shift.cashierId === userId && <small className="block">Your shift</small>}</td>
          <td>{businessDate(shift.openedAt, business.timeZone)}</td>
          {[shift.opening, shift.received, shift.refunded, shift.cashIn, shift.cashOut, shift.expected, shift.counted, shift.variance].map((value, index) =>
            <td key={index}>{format(value)}</td>)}
          <td>{canUseDrawer && !shift.closedAt && shift.cashierId === userId
            ? <button className="text-button" type="button" onClick={() => setAction(shift)}>Close register</button>
            : <Status value={shift.closedAt ? 'Closed' : 'Open'} />}</td>
        </tr>)} />
    </article>
    {history && <CashTransferDialog token={token} scope={scope} shift={history} userId={userId} close={() => setHistory(undefined)} />}
    {action && canUseDrawer && (action !== 'open' || result.isSuccess && !result.data.hasOpenShift) && <RegisterAction token={token} scope={scope} shift={action === 'open' ? undefined : action}
      onClose={() => setAction(undefined)} />}
  </section>
}

function RegisterAction({ token, scope, shift, onClose }: Omit<Props, 'userId'> & { shift?: Shift; onClose: () => void }) {
  const { business, branch } = scope
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState(shift ? '' : '0.00')
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState<unknown>()
  const commandId = useCommandId()
  const client = useQueryClient()
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (posting) return
    const body = shift ? { counted: amount } : { branchId: branch.id, label, opening: amount }
    setPosting(true)
    setError(undefined)
    try {
      await request(token, endpoint(business.id, shift ? `cash-registers/shifts/${shift.id}/close` : 'cash-registers/shifts'), {
        method: 'POST', body: JSON.stringify({ ...body, clientId: commandId(body) }),
      })
      await client.invalidateQueries({ queryKey: ['cash-registers', business.id, branch.id] })
      onClose()
    } catch (caught) {
      setError(caught)
    } finally {
      setPosting(false)
    }
  }
  return <Modal title={shift ? 'Close cash register' : 'Open cash register'}
    description={shift ? `Count the cash in ${shift.label} before closing this shift.` : `Start a drawer shift for ${branch.name}.`}
    onClose={() => { if (!posting) onClose() }}>
    <form onSubmit={(event) => void submit(event)}>
      <fieldset className="panel-notice phase3-form" disabled={posting}>
        {error ? <ErrorNotice error={error} /> : null}
        {!shift && <Field label="Drawer name"><input required maxLength={60} value={label} onChange={(event) => setLabel(event.target.value)} /></Field>}
        <Field label={shift ? 'Counted cash' : 'Opening cash'}><input required inputMode="decimal" pattern={decimalCost}
          value={amount} onChange={(event) => setAmount(event.target.value)} /></Field>
      </fieldset>
      <div className="modal-actions">
        <button className="button" type="button" disabled={posting} onClick={onClose}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={posting}>{posting ? 'Saving…' : shift ? 'Close cash register' : 'Start shift'}</button>
      </div>
    </form>
  </Modal>
}
