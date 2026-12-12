import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Settings } from 'lucide-react'
import { endpoint, paymentLabels, request, type Business, type PaymentMethod } from './api'
import { ErrorNotice, Skeleton } from './ui'

type MethodState = { methods: Array<{ method: PaymentMethod; enabled: boolean }> }
type Props = { token: string; business: Business; onDirty: (dirty: boolean) => void }

const descriptions: Record<PaymentMethod, string> = {
  cash: 'Always enabled. Offline checkout is cash-only, so cash cannot be turned off.',
  card: 'Card payments recorded with a transaction reference.',
  bank_transfer: 'Bank transfers recorded with a transaction reference.',
  on_account: 'Credit sales charged to a customer account. Still requires the accounting permission at checkout.',
}

export default function PaymentMethods({ token, business, onDirty }: Props) {
  const [saved, setSaved] = useState(false)
  const settings = useQuery({
    queryKey: ['payment-methods', business.id],
    queryFn: ({ signal }) => request<MethodState>(token, endpoint(business.id, 'payment-methods'), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><Settings size={14} /> Settings</p>
      <h1>Payment methods</h1>
      <p className="page-subtitle">Choose which tenders checkout accepts. Disabled methods disappear from checkout
        and are rejected by the server; refunds still return to the original tender.</p>
    </div></div>
    <article className="card editor-card">
      {saved && <p className="panel-notice" role="status">Payment methods saved.</p>}
      {settings.isPending && <Skeleton className="table-skeleton" />}
      {settings.isError && <div className="panel-notice"><ErrorNotice error={settings.error} retry={() => void settings.refetch()} /></div>}
      {settings.data && <MethodsForm token={token} business={business} state={settings.data} onDirty={onDirty}
        saved={() => setSaved(true)} key={JSON.stringify(settings.data.methods)} />}
    </article>
  </section>
}

function MethodsForm({ token, business, state, onDirty, saved }: Props & {
  state: MethodState; saved: () => void
}) {
  const cache = useQueryClient()
  const initial = new Map(state.methods.map(({ method, enabled }) => [method, enabled]))
  const [card, setCard] = useState(initial.get('card') ?? true)
  const [bankTransfer, setBankTransfer] = useState(initial.get('bank_transfer') ?? true)
  const [onAccount, setOnAccount] = useState(initial.get('on_account') ?? true)
  const dirty = card !== (initial.get('card') ?? true)
    || bankTransfer !== (initial.get('bank_transfer') ?? true)
    || onAccount !== (initial.get('on_account') ?? true)
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])
  const save = useMutation({
    mutationFn: () => request<MethodState>(token, endpoint(business.id, 'payment-methods'), {
      method: 'PUT', body: JSON.stringify({ card, bankTransfer, onAccount }),
    }),
    onSuccess: async () => {
      saved()
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['payment-methods', business.id] }),
        cache.invalidateQueries({ queryKey: ['profile'] }),
      ])
    },
  })
  const toggles: Array<{ method: PaymentMethod; checked: boolean; change: (value: boolean) => void }> = [
    { method: 'cash', checked: true, change: () => {} },
    { method: 'card', checked: card, change: setCard },
    { method: 'bank_transfer', checked: bankTransfer, change: setBankTransfer },
    { method: 'on_account', checked: onAccount, change: setOnAccount },
  ]

  return <form className="panel-notice phase3-form" onSubmit={(event) => {
    event.preventDefault()
    if (dirty && !save.isPending) save.mutate()
  }}>
    <fieldset className="phase3-form" disabled={save.isPending}>
      <legend>Checkout tenders</legend>
      {toggles.map(({ method, checked, change }) => <label key={method} className="menu-setting">
        <input type="checkbox" checked={checked} disabled={method === 'cash'}
          onChange={(event) => change(event.target.checked)} />
        <span><strong>{paymentLabels[method]}</strong> — {descriptions[method]}</span>
      </label>)}
    </fieldset>
    {save.isError && <ErrorNotice error={save.error} />}
    <div className="modal-actions">
      <button type="submit" className="button button-primary" disabled={!dirty || save.isPending}>
        {save.isPending ? 'Saving…' : 'Save payment methods'}</button>
    </div>
  </form>
}
