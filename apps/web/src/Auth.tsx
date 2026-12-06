import { useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ArrowLeft, ArrowRight, Building2, CheckCircle2, ChartNoAxesCombined, Layers3, LockKeyhole, Store } from 'lucide-react'
import { auth, brandName, request } from './api'
import type { Business } from './api'
import { ErrorNotice, Field, Wordmark } from './ui'

type Mode = 'login' | 'register' | 'forgot' | 'reset'

export function EntryLayout({ children }: { children: ReactNode }) {
  return <main className="entry-layout">
    <div className="entry-content">
      <div className="entry-brand"><Wordmark /></div>
      {children}
    </div>
    <aside className="entry-aside" aria-label="POS Pro capabilities">
      <div className="entry-pattern" />
      <div className="entry-aside-content">
        <span className="entry-icon"><Layers3 size={30} /></span>
        <h2>Run your business<br />from one workspace.</h2>
        <p>Keep sales, products, and stock in view wherever you work.</p>
        <div className="entry-features">
          <span><Store size={17} /> Branch operations</span>
          <span><ChartNoAxesCombined size={17} /> Sales reporting</span>
          <span><LockKeyhole size={17} /> Role-based access</span>
        </div>
      </div>
    </aside>
  </main>
}

export function SignIn({ recovery, onRecoveryDone }: { recovery: boolean; onRecoveryDone: () => void }) {
  const [mode, setMode] = useState<Mode>('login')
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [pending, setPending] = useState(false)
  const view = recovery ? 'reset' : mode

  function navigate(next: Mode) {
    setMode(next)
    setStatus('')
    setError(null)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!auth) return
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password') ?? '')
    setStatus('')
    setError(null)
    setPending(true)
    try {
      if (view === 'login') {
        const result = await auth.auth.signInWithPassword({ email, password })
        if (result.error) throw result.error
      } else if (view === 'register') {
        const result = await auth.auth.signUp({ email, password, options: {
          data: { full_name: String(form.get('fullName')) },
          emailRedirectTo: window.location.origin,
        } })
        if (result.error) throw result.error
        if (!result.data.session) setStatus('Check your email for a confirmation link to finish creating your account.')
      } else if (view === 'forgot') {
        const result = await auth.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/?recovery=1` })
        if (result.error) throw result.error
        setStatus('If this email has an account, a password reset link will arrive shortly.')
      } else {
        if (String(form.get('confirmPassword')) !== password) throw new Error('The passwords must match.')
        const result = await auth.auth.updateUser({ password })
        if (result.error) throw result.error
        onRecoveryDone()
      }
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  const copy = {
    login: ['Welcome back', 'Sign in to your business workspace.', 'Sign in'],
    register: ['Create your account', 'Start setting up your business workspace.', 'Create account'],
    forgot: ['Reset your password', 'Enter your account email to request a reset link.', 'Send reset link'],
    reset: ['Choose a new password', 'Use at least eight characters for your new password.', 'Update password'],
  }[view]

  return <EntryLayout><section className="entry-form">
    <h1>{copy[0]}</h1><p>{copy[1]}</p>
    {error ? <ErrorNotice error={error} /> : null}
    {status && <div className="notice notice-success" role="status"><CheckCircle2 size={18} />{status}</div>}
    <form onSubmit={(event) => void submit(event)} key={view}>
      {view === 'register' && <Field label="Full name"><input name="fullName" autoComplete="name" required maxLength={100} placeholder="Your name" /></Field>}
      {view !== 'reset' && <Field label="Email address"><input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required maxLength={254} placeholder="you@company.com" /></Field>}
      {view !== 'forgot' && <Field label={view === 'reset' ? 'New password' : 'Password'}><input name="password" type="password" autoComplete={view === 'login' ? 'current-password' : 'new-password'} required minLength={view === 'login' ? 1 : 8} placeholder="Enter password" /></Field>}
      {view === 'reset' && <Field label="Confirm password"><input name="confirmPassword" type="password" autoComplete="new-password" required minLength={8} placeholder="Repeat password" /></Field>}
      {view === 'login' && <button type="button" className="text-button forgot-button" onClick={() => navigate('forgot')}>Forgot password?</button>}
      <button className="button button-primary entry-submit" type="submit" disabled={pending}>{pending ? 'Please wait…' : copy[2]} <ArrowRight size={16} /></button>
    </form>
    {view === 'login' && <p className="entry-alternate">New to {brandName}? <button type="button" className="text-button" onClick={() => navigate('register')}>Create an account</button></p>}
    {view !== 'login' && view !== 'reset' && <button type="button" className="text-button entry-back" onClick={() => navigate('login')}><ArrowLeft size={16} /> Back to sign in</button>}
  </section></EntryLayout>
}

type OnboardingValues = {
  name: string; category: string; country: string; currency: string; timeZone: string
  branchName: string; warehouseName: string; address: string; phone: string; email: string; taxNumber: string; invoicePrefix: string
}

const defaultBusiness: OnboardingValues = {
  name: '', category: 'retail', country: 'PK', currency: 'PKR', timeZone: 'Asia/Karachi',
  branchName: 'Main branch', warehouseName: 'Main warehouse', address: '', phone: '', email: '', taxNumber: '', invoicePrefix: 'INV',
}

export function Onboarding({ token, onCreated, onCancel, onLogout }: {
  token: string; onCreated: (business: Business) => void; onCancel?: () => void; onLogout: () => void
}) {
  const [values, setValues] = useState(defaultBusiness)
  const [stage, setStage] = useState(1)
  const [error, setError] = useState<unknown>(null)
  const [pending, setPending] = useState(false)

  function update(key: keyof OnboardingValues, value: string) {
    setValues((current) => ({ ...current, [key]: value }))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (stage === 1) {
      setStage(2)
      return
    }
    setPending(true)
    setError(null)
    try {
      const data = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()]))
      onCreated(await request<Business>(token, '/businesses', { method: 'POST', body: JSON.stringify(data) }))
    } catch (caught) {
      setError(caught)
    } finally {
      setPending(false)
    }
  }

  return <EntryLayout><section className="entry-form onboarding">
    <div className="onboarding-step"><Building2 size={16} /> Step {stage} of 2</div>
    <h1>Set up your business</h1>
    <p>{stage === 1 ? 'Choose your business details and regional defaults.' : 'Create your first branch and stock location.'}</p>
    {error ? <ErrorNotice error={error} /> : null}
    <form onSubmit={(event) => void submit(event)}>
      {stage === 1 ? <div className="form-grid">
        <Field label="Business name" wide><input value={values.name} onChange={(event) => update('name', event.target.value)} required minLength={2} maxLength={120} autoComplete="organization" placeholder="e.g. Tandoor Market" /></Field>
        <Field label="Business category" wide><select value={values.category} onChange={(event) => update('category', event.target.value)}>
          <option value="retail">Retail</option><option value="wholesale">Wholesale</option><option value="pharmacy">Pharmacy</option><option value="restaurant">Restaurant</option><option value="clothing">Clothing</option><option value="electronics">Electronics</option><option value="services">Services</option>
        </select></Field>
        <Field label="Country code"><input value={values.country} onChange={(event) => update('country', event.target.value.toUpperCase())} required maxLength={2} pattern="[A-Z]{2}" autoComplete="country" /></Field>
        <Field label="Currency code"><input value={values.currency} onChange={(event) => update('currency', event.target.value.toUpperCase())} required maxLength={3} pattern="[A-Z]{3}" /></Field>
        <Field label="Time zone" wide><input value={values.timeZone} onChange={(event) => update('timeZone', event.target.value)} required list="time-zones" />
          <datalist id="time-zones">{Intl.supportedValuesOf('timeZone').map((zone) => <option key={zone}>{zone}</option>)}<option>Asia/Karachi</option><option>UTC</option></datalist>
        </Field>
      </div> : <div className="form-grid">
        <Field label="Branch name"><input required value={values.branchName} onChange={(event) => update('branchName', event.target.value)} maxLength={100} /></Field>
        <Field label="Warehouse name"><input required value={values.warehouseName} onChange={(event) => update('warehouseName', event.target.value)} maxLength={100} /></Field>
        <Field label="Business email"><input type="email" value={values.email} onChange={(event) => update('email', event.target.value)} maxLength={254} /></Field>
        <Field label="Phone"><input type="tel" value={values.phone} onChange={(event) => update('phone', event.target.value)} maxLength={32} /></Field>
        <Field label="Address" wide><input value={values.address} onChange={(event) => update('address', event.target.value)} maxLength={240} /></Field>
        <Field label="Tax registration number"><input value={values.taxNumber} onChange={(event) => update('taxNumber', event.target.value)} maxLength={60} /></Field>
        <Field label="Invoice prefix"><input value={values.invoicePrefix} onChange={(event) => update('invoicePrefix', event.target.value.toUpperCase())} maxLength={12} /></Field>
      </div>}
      <div className="onboarding-actions">
        {stage === 2 && <button className="button" type="button" onClick={() => setStage(1)}><ArrowLeft size={16} /> Back</button>}
        <button className="button button-primary" type="submit" disabled={pending}>{pending ? 'Creating business…' : stage === 1 ? 'Continue' : 'Create business'}<ArrowRight size={16} /></button>
      </div>
    </form>
    <button className="text-button entry-back" type="button" onClick={onCancel || onLogout}>{onCancel ? 'Back to workspace' : 'Sign out'}</button>
  </section></EntryLayout>
}
