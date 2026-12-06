import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { BrowserRouter, useSearchParams } from 'react-router-dom'
import { AlertCircle } from 'lucide-react'
import { ApiError, auth, brandName, request, store, stored } from './api'
import type { Profile, WorkspaceScope } from './api'
import { EntryLayout, Onboarding, SignIn } from './Auth'
import { ErrorNotice, Skeleton } from './ui'
import { SaleSyncProvider } from './SaleSync'
import Workspace from './Workspace'
import { useOnline } from './Header'
import './styles.css'

function SessionWorkspace({ session, dark, toggleTheme }: { session: Session; dark: boolean; toggleTheme: () => void }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: {
    queries: { staleTime: 20_000, retry: (count, error) => count < 1 && (!(error instanceof ApiError) || error.status === 0 || error.status >= 500) },
  } }))
  return <QueryClientProvider client={client}><Authenticated session={session} dark={dark} toggleTheme={toggleTheme} /></QueryClientProvider>
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [params, setParams] = useSearchParams()
  const [recovering, setRecovering] = useState(params.get('recovery') === '1')
  const [dark, setDark] = useState(() => stored('pos-pro:dark', window.matchMedia('(prefers-color-scheme: dark)').matches))

  useEffect(() => {
    document.title = brandName
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    store('pos-pro:dark', dark)
  }, [dark])

  useEffect(() => {
    if (!auth) return
    const subscription = auth.auth.onAuthStateChange((event, current) => {
      if (event === 'PASSWORD_RECOVERY') setRecovering(true)
      setSession(current)
      setReady(true)
    })
    void auth.auth.getSession().then(({ error: sessionError }) => { if (sessionError) setError(sessionError) })
    return () => subscription.data.subscription.unsubscribe()
  }, [])

  if (!auth) return <EntryLayout><section className="entry-form">
    <h1>Set up your local environment</h1><p>Configure the Supabase URL and publishable key in the project environment, then restart the web server.</p>
    <div className="notice notice-error"><AlertCircle size={17} />Authentication service configuration is missing.</div>
  </section></EntryLayout>
  if (!ready) return <EntryLayout><section className="entry-form"><Skeleton className="table-skeleton" /></section></EntryLayout>
  if (error && !session) return <EntryLayout><section className="entry-form"><h1>Sign-in unavailable</h1><ErrorNotice error={error} /><button className="button" type="button" onClick={() => { setError(null); setRecovering(false); setParams({}, { replace: true }) }}>Return to sign in</button></section></EntryLayout>
  if (recovering && session) return <SignIn recovery onRecoveryDone={() => { setRecovering(false); setParams({}, { replace: true }) }} />
  if (!session) return <SignIn recovery={false} onRecoveryDone={() => {}} />
  return <SessionWorkspace key={session.user.id} session={session} dark={dark} toggleTheme={() => setDark((current) => !current)} />
}

function Authenticated({ session, dark, toggleTheme }: { session: Session; dark: boolean; toggleTheme: () => void }) {
  const token = session.access_token
  const online = useOnline()
  const identityKey = ['profile', session.user.id]
  const profile = useQuery({ queryKey: identityKey, queryFn: ({ signal }) => request<Profile>(token, '/me', { signal }) })
  const query = useQueryClient()
  const [createBusiness, setCreateBusiness] = useState(false)
  const [logoutError, setLogoutError] = useState<unknown>(null)
  const selectionKey = `pos-pro:scope:${session.user.id}`
  const [selection, setSelection] = useState(() => stored<Partial<{ businessId: string; branchId: string; warehouseId: string }>>(selectionKey, {}))

  const business = profile.data?.businesses.find((item) => item.id === selection.businessId) ?? profile.data?.businesses[0]
  const branch = business?.branches.find((item) => item.id === selection.branchId) ?? business?.branches[0]
  const warehouse = branch?.warehouses.find((item) => item.id === selection.warehouseId) ?? branch?.warehouses[0]
  const scope: WorkspaceScope | undefined = business && branch && warehouse ? { business, branch, warehouse } : undefined

  function choose(next: typeof selection) {
    setSelection(next)
    store(selectionKey, next)
  }

  async function signOut() {
    setLogoutError(null)
    const result = await auth?.auth.signOut({ scope: 'local' })
    if (result?.error) setLogoutError(result.error)
    else query.clear()
  }

  if (profile.isPending) return <EntryLayout><section className="entry-form"><h1>Opening your workspace</h1>{online ? <Skeleton className="table-skeleton" /> : <p role="status">You are offline. Reconnect to verify this session and synchronize saved sales.</p>}</section></EntryLayout>
  if (profile.isError) return <EntryLayout><section className="entry-form"><h1>Workspace unavailable</h1><ErrorNotice error={profile.error} retry={() => void profile.refetch()} /><button className="button" type="button" onClick={() => void signOut()}>Sign out</button>{logoutError ? <ErrorNotice error={logoutError} /> : null}</section></EntryLayout>
  if (!business || createBusiness) return <Onboarding token={token} onCreated={(newBusiness) => {
    query.setQueryData<Profile>(identityKey, (current) => current ? { ...current, businesses: [...current.businesses, newBusiness] } : current)
    choose({ businessId: newBusiness.id })
    setCreateBusiness(false)
  }} onCancel={business ? () => setCreateBusiness(false) : undefined} onLogout={() => void signOut()} />
  if (!scope) return <EntryLayout><section className="entry-form"><h1>No branch access</h1><p>Your account needs access to a branch and warehouse to use this business.</p><button className="button" type="button" onClick={() => setCreateBusiness(true)}>Create a business</button><button className="text-button" type="button" onClick={() => void signOut()}>Sign out</button></section></EntryLayout>

  return <SaleSyncProvider key={business.id} token={token} userId={profile.data.id} businessId={business.id} enabled={business.permissions.includes('sales.write')}>
    <Workspace key={`${business.id}:${scope.branch.id}:${scope.warehouse.id}`} user={profile.data} token={token} scope={scope} dark={dark} toggleTheme={toggleTheme}
      setBusiness={(businessId) => choose({ businessId })} setBranch={(branchId) => choose({ businessId: business.id, branchId })}
      setWarehouse={(warehouseId) => choose({ businessId: business.id, branchId: scope.branch.id, warehouseId })}
      startOnboarding={() => setCreateBusiness(true)} signOut={() => void signOut()} />
    {logoutError ? <div className="floating-notice"><ErrorNotice error={logoutError} retry={() => void signOut()} /></div> : null}
  </SaleSyncProvider>
}

createRoot(document.getElementById('root')!).render(<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>)
