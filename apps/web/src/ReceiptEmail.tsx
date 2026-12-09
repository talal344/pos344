import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Mail } from 'lucide-react'
import { endpoint, request } from './api'
import { ErrorNotice, Field } from './ui'

export function ReceiptEmail({ token, businessId, saleId }: { token: string; businessId: string; saleId: string }) {
  const [recipient, setRecipient] = useState('')
  const [step, setStep] = useState<'closed' | 'address' | 'confirm' | 'sent'>('closed')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>()
  const availability = useQuery({
    queryKey: ['receipt-email', businessId],
    queryFn: ({ signal }) => request<{ enabled: boolean }>(token, endpoint(businessId, 'receipt-email'), { signal }),
    staleTime: 60_000,
  })
  if (!availability.data?.enabled) return null

  async function send() {
    setPending(true)
    setError(undefined)
    try {
      await request(token, endpoint(businessId, `receipt-email/${saleId}`), {
        method: 'POST', body: JSON.stringify({ recipient: recipient.trim(), confirmed: true }),
      })
      setStep('sent')
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  return <div className="panel-notice receipt-email-section">
    {step === 'closed' && <div><button className="button" type="button" onClick={() => setStep('address')}><Mail size={16} /> Email receipt</button></div>}
    {step === 'address' && <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); setStep('confirm') }}>
      <Field label="Recipient email"><input type="email" maxLength={254} required value={recipient}
        onChange={(event) => setRecipient(event.target.value)} /></Field>
      <button type="submit" className="button">Review address</button>
    </form>}
    {step === 'confirm' && <>
      <p>Send the original receipt to <strong>{recipient.trim()}</strong>?</p>
      {error ? <ErrorNotice error={error} /> : null}
      <div className="page-actions">
        <button className="button" type="button" disabled={pending} onClick={() => { setStep('address'); setError(undefined) }}>Edit address</button>
        <button className="button button-primary" type="button" disabled={pending}
          onClick={() => void send()}>{pending ? 'Sending…' : 'Send receipt email'}</button>
      </div>
    </>}
    {step === 'sent' && <p role="status">The email provider accepted the receipt for {recipient.trim()}.</p>}
  </div>
}
