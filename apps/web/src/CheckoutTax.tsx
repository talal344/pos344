import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Settings } from 'lucide-react'
import { ApiError, endpoint, request, type Business, type Profile } from './api'
import { ErrorNotice, Field } from './ui'

export default function CheckoutTax({ token, userId, business, onDirty }: {
  token: string; userId: string; business: Business; onDirty: (dirty: boolean) => void
}) {
  const client = useQueryClient()
  const [draft, setDraft] = useState<{ value: string; expectedRate: number } | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState<unknown>(null)
  const value = draft?.value ?? (business.taxRateBps / 100).toFixed(2)
  const [whole, fraction = ''] = value.split('.')
  const rate = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  const valid = /^\d{1,3}(\.\d{1,2})?$/.test(value) && rate <= 10_000
  const stale = draft !== null && draft.expectedRate !== business.taxRateBps
  const dirty = draft !== null && (!valid || rate !== business.taxRateBps)
  useEffect(() => { onDirty(dirty) }, [onDirty, dirty])

  async function save() {
    if (!draft || saving || !dirty || !valid || stale) return
    setSaving(true)
    setMessage('')
    setError(null)
    const profileKey = ['profile', userId]
    try {
      const updated = await request<{ taxRateBps: number }>(token, endpoint(business.id, 'checkout-tax'), {
        method: 'PUT', body: JSON.stringify({ taxRateBps: rate, expectedTaxRateBps: draft.expectedRate }),
      })
      await client.cancelQueries({ queryKey: profileKey })
      client.setQueryData<Profile>(profileKey, (profile) => profile && {
        ...profile, businesses: profile.businesses.map((item) => item.id === business.id ? { ...item, ...updated } : item),
      })
      setDraft(null)
      setMessage('Checkout tax rate saved.')
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'TAX_RATE_CHANGED') void client.invalidateQueries({ queryKey: profileKey })
      setError(caught)
    } finally {
      setSaving(false)
    }
  }

  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><Settings size={14} /> Settings <span>/</span> Checkout</p>
      <h1>Checkout tax</h1>
    </div></div>
    <form className="card editor-card" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <div className="panel-notice">
        <p>POS Pro adds this rate to the discounted subtotal on new sales. Set it to 0% to turn off tax.</p>
        <Field label="Sales tax rate (%)" error={!valid && value ? 'Enter a rate from 0 to 100 with up to two decimal places.' : undefined}>
          <input required inputMode="decimal" maxLength={6} value={value} disabled={saving} onChange={(event) => {
            setDraft({ value: event.target.value, expectedRate: draft?.expectedRate ?? business.taxRateBps })
            setMessage('')
            setError(null)
          }} />
        </Field>
        {message && <p className="notice notice-success" role="status">{message}</p>}
        {error ? <ErrorNotice error={error} /> : null}
        {stale && <p role="status">The current rate is {(business.taxRateBps / 100).toFixed(2)}%. Reset to review it before saving.</p>}
      </div>
      <div className="modal-actions">
        {draft && <button type="button" className="button" disabled={saving} onClick={() => { setDraft(null); setError(null) }}>Reset</button>}
        <button type="submit" className="button button-primary" disabled={saving || !dirty || !valid || stale}>{saving ? 'Saving…' : 'Save tax rate'}</button>
      </div>
    </form>
  </section>
}
