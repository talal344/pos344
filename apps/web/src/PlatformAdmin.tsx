import { useState, type FormEvent } from 'react'
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as Dropdown from '@radix-ui/react-dropdown-menu'
import { BadgeHelp, Building2, ChevronDown, ChevronRight, CreditCard, LogOut, Moon, Search, Shield, Sun } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { EntryLayout } from './Auth'
import { ApiError, auth, businessDate, request } from './api'
import SupportCases from './SupportCases'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status, Wordmark } from './ui'

const planNames = { standard: 'Standard', offline: 'Offline checkout' }
type SubscriptionTerms = {
  plan: keyof typeof planNames
  status: 'active' | 'paused'
  validThrough: string | null
  version: number
}
type Subscription = SubscriptionTerms & { id: string; name: string; country: string; state: 'active' | 'paused' | 'expired' }
type SubscriptionChange = {
  id: string; actorId: string; previous: SubscriptionTerms; current: SubscriptionTerms; reason: string; createdAt: string
}
type Props = { token: string; email: string; dark: boolean; toggleTheme: () => void }

export default function PlatformAdmin(props: Props) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }))
  return <QueryClientProvider client={client}><PlatformWorkspace {...props} /></QueryClientProvider>
}

function PlatformWorkspace({ token, email, dark, toggleTheme }: Props) {
  const [params] = useSearchParams()
  const support = params.get('view') === 'support'
  const [signOutError, setSignOutError] = useState<unknown>()
  const access = useQuery({
    queryKey: ['platform', 'access'],
    queryFn: ({ signal }) => request<{ administrator: boolean }>(token, '/platform/access', { signal }),
    refetchInterval: 30_000,
  })

  async function signOut() {
    const result = await auth?.auth.signOut({ scope: 'local' })
    if (result?.error) setSignOutError(result.error)
  }

  if (access.isPending) return <EntryLayout><Skeleton className="table-skeleton" /></EntryLayout>
  if (access.isError || !access.data?.administrator) return <EntryLayout><section className="entry-form">
    <h1>{access.isError ? 'Platform access unavailable' : 'Platform access required'}</h1>
    {access.isError ? <ErrorNotice error={access.error} retry={() => void access.refetch()} /> : <p>Sign in with an authorized platform administrator account.</p>}
    {signOutError ? <ErrorNotice error={signOutError} /> : null}
    <div className="flex flex-wrap gap-2">
      <Link className="button" to="/">Business workspace</Link>
      <button className="button" type="button" onClick={() => void signOut()}>Sign out</button>
    </div>
  </section></EntryLayout>

  return <div className="app-shell">
    <header className="application-header">
      <div className="header-main">
        <Wordmark /><span className="header-separator" />
        <span className="header-selector"><Shield size={16} /> Platform administration</span>
        <div className="header-tools">
          <button className="header-icon" type="button" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={toggleTheme}>{dark ? <Sun size={17} /> : <Moon size={17} />}</button>
        </div>
      </div>
      <nav className="main-menu" aria-label="Platform navigation">
        <Dropdown.Root>
          <Dropdown.Trigger className="main-menu-trigger current"><Shield size={15} />Platform<ChevronDown size={12} /></Dropdown.Trigger>
          <Dropdown.Portal><Dropdown.Content className="dropdown-panel" align="start" sideOffset={6} collisionPadding={10}>
            <Dropdown.Sub>
              <Dropdown.SubTrigger className="dropdown-item dropdown-subtrigger"><Building2 size={16} />Businesses<ChevronRight className="sub-chevron" size={15} /></Dropdown.SubTrigger>
              <Dropdown.Portal><Dropdown.SubContent className="dropdown-panel" sideOffset={5} collisionPadding={10}>
                <Dropdown.Item asChild className={`dropdown-item${support ? '' : ' dropdown-active'}`}><Link to="/admin"><CreditCard size={16} />Subscriptions</Link></Dropdown.Item>
                <Dropdown.Item asChild className={`dropdown-item${support ? ' dropdown-active' : ''}`}><Link to="/admin?view=support"><BadgeHelp size={16} />Support Cases</Link></Dropdown.Item>
              </Dropdown.SubContent></Dropdown.Portal>
            </Dropdown.Sub>
          </Dropdown.Content></Dropdown.Portal>
        </Dropdown.Root>
        <Dropdown.Root>
          <Dropdown.Trigger className="main-menu-trigger">Account<ChevronDown size={12} /></Dropdown.Trigger>
          <Dropdown.Portal><Dropdown.Content className="dropdown-panel" align="start" sideOffset={6} collisionPadding={10}>
            <Dropdown.Label className="dropdown-label">{email}</Dropdown.Label>
            <Dropdown.Item asChild className="dropdown-item"><Link to="/"><Building2 size={16} />Business workspace</Link></Dropdown.Item>
            <Dropdown.Item className="dropdown-item dropdown-danger" onSelect={() => void signOut()}><LogOut size={16} />Sign out</Dropdown.Item>
          </Dropdown.Content></Dropdown.Portal>
        </Dropdown.Root>
      </nav>
    </header>
    <main className="workspace-content">
      {signOutError ? <ErrorNotice error={signOutError} /> : null}
      {support ? <SupportCases token={token} /> : <Subscriptions token={token} />}
    </main>
  </div>
}

function Subscriptions({ token }: { token: string }) {
  const client = useQueryClient()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Subscription>()
  const [message, setMessage] = useState('')
  const subscriptions = useQuery({
    queryKey: ['platform', 'subscriptions', search.trim(), page],
    queryFn: ({ signal }) => request<{ items: Subscription[]; page: number; hasMore: boolean }>(token,
      `/platform/subscriptions?${new URLSearchParams({ q: search.trim(), page: String(page) })}`, { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Shield size={14} /> Platform <span>/</span> Businesses</p>
      <h1>Subscriptions</h1><p className="page-subtitle">Manage checkout access and review subscription changes.</p></div></div>
    {message && <p role="status" className="notice notice-success">{message}</p>}
    <article className="card">
      <div className="table-toolbar"><label className="search-control"><Search size={16} /><input type="search"
        aria-label="Search businesses" placeholder="Business name or ID" maxLength={120} value={search}
        onChange={(event) => { setSearch(event.target.value); setPage(1); setMessage('') }} /></label></div>
      {subscriptions.isPending && <Skeleton className="table-skeleton" />}
      {subscriptions.isError && <ErrorNotice error={subscriptions.error} retry={() => void subscriptions.refetch()} />}
      {subscriptions.isSuccess && subscriptions.data.items.length === 0 && <Empty title="No businesses found" />}
      {subscriptions.isSuccess && subscriptions.data.items.length > 0 && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Business</th><th scope="col">Plan</th><th scope="col">Checkout</th><th scope="col">Valid through (UTC)</th><th scope="col">Action</th></tr></thead>
        <tbody>{subscriptions.data.items.map((subscription) => <tr key={subscription.id}>
          <td><strong>{subscription.name}</strong><small className="block">{subscription.country}</small></td>
          <td>{planNames[subscription.plan]}</td><td><Status value={subscription.state} /></td>
          <td>{subscription.validThrough ?? 'No expiry'}</td>
          <td><button className="text-button" type="button" onClick={() => { setSelected(subscription); setMessage('') }}>Manage
            <span className="sr-only"> {subscription.name}</span></button></td>
        </tr>)}</tbody>
      </table></div>}
      {(page > 1 || subscriptions.data?.hasMore) && <div className="table-toolbar">
        <button className="button button-sm" type="button" disabled={page === 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
        <span>Page {page}</span>
        <button className="button button-sm" type="button" disabled={!subscriptions.data?.hasMore} onClick={() => setPage((value) => value + 1)}>Next</button>
      </div>}
    </article>
    {selected && <SubscriptionEditor token={token} subscription={selected} onClose={() => setSelected(undefined)}
      onSaved={async () => {
        await client.invalidateQueries({ queryKey: ['platform', 'subscriptions'] })
        setSelected(undefined)
        setMessage('Subscription saved.')
      }} />}
  </section>
}

function SubscriptionEditor({ token, subscription, onClose, onSaved }: {
  token: string; subscription: Subscription; onClose: () => void; onSaved: () => Promise<void>
}) {
  const [plan, setPlan] = useState(subscription.plan)
  const [status, setStatus] = useState(subscription.status)
  const [validThrough, setValidThrough] = useState(subscription.validThrough ?? '')
  const [reason, setReason] = useState('')
  const client = useQueryClient()
  const path = `/platform/subscriptions/${subscription.id}`
  const history = useQuery({
    queryKey: ['platform', 'subscription-history', subscription.id],
    queryFn: ({ signal }) => request<SubscriptionChange[]>(token, `${path}/history`, { signal }),
  })
  const save = useMutation({
    mutationFn: () => request(token, path, { method: 'PUT', body: JSON.stringify({
      plan, status, validThrough: validThrough || null, version: subscription.version, reason: reason.trim(),
    }) }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ['platform', 'subscription-history', subscription.id] })
      await onSaved()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'SUBSCRIPTION_CHANGED') {
        void client.invalidateQueries({ queryKey: ['platform', 'subscriptions'] })
      }
    },
  })
  function submit(event: FormEvent) {
    event.preventDefault()
    if (reason.trim().length >= 3 && !save.isPending) save.mutate()
  }
  const unchanged = plan === subscription.plan && status === subscription.status && validThrough === (subscription.validThrough ?? '')
  return <Modal title={subscription.name} description="Changes apply to new checkout and offline authorization." onClose={() => { if (!save.isPending) onClose() }}>
    <form className="space-y-3" onSubmit={submit}>
      <Field label="Plan"><select value={plan} onChange={(event) => setPlan(event.target.value as SubscriptionTerms['plan'])}>
        <option value="standard">Standard</option><option value="offline">Offline checkout</option>
      </select></Field>
      <Field label="Checkout status"><select value={status} onChange={(event) => setStatus(event.target.value as SubscriptionTerms['status'])}>
        <option value="active">Active</option><option value="paused">Paused</option>
      </select></Field>
      <Field label="Valid through (UTC)"><input type="date" value={validThrough} onChange={(event) => setValidThrough(event.target.value)} /></Field>
      <Field label="Reason for change"><textarea required minLength={3} maxLength={250} rows={2} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
      {save.isError && <ErrorNotice error={save.error} />}
      <div className="modal-actions">
        <button className="button" type="button" onClick={onClose} disabled={save.isPending}>Close</button>
        <button className="button button-primary" type="submit" disabled={unchanged || reason.trim().length < 3 || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save subscription'}
        </button>
      </div>
    </form>
    <section className="panel-notice space-y-2" aria-label="Subscription history">
      <h3>Recent changes</h3>
      {history.isPending && <Skeleton />}
      {history.isError && <ErrorNotice error={history.error} retry={() => void history.refetch()} />}
      {history.data?.length === 0 && <p>No changes recorded.</p>}
      {history.data?.map((change) => <div key={change.id}>
        <p><strong>{change.reason}</strong> · {businessDate(change.createdAt, 'UTC')}</p>
        <p>{planNames[change.previous.plan]}, {change.previous.status}, {change.previous.validThrough ?? 'no expiry'} → {planNames[change.current.plan]}, {change.current.status}, {change.current.validThrough ?? 'no expiry'}</p>
        <small>Administrator {change.actorId}</small>
      </div>)}
    </section>
  </Modal>
}
