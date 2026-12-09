import { lazy, StrictMode, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Session } from '@supabase/supabase-js'
import { BrowserRouter, useLocation, useSearchParams } from 'react-router-dom'
import { AlertCircle } from 'lucide-react'
import { ApiError, auth, brandName, endpoint, request, store, stored } from './api'
import type { Profile, WorkspaceScope } from './api'
import { EntryLayout, Onboarding, SignIn } from './Auth'
import { ErrorNotice, Skeleton } from './ui'
import { SaleSyncProvider } from './SaleSync'
import Workspace from './Workspace'
import { useOnline } from './Header'
import { forgetOfflineGrant, preparedUser, useOfflineGrant, type OfflineGrant } from './offline'
import { androidAuthPath, observeAndroidAuthLinks } from './android'
import './styles.css'

const PlatformAdmin = lazy(() => import('./PlatformAdmin'))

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
  const { pathname } = useLocation()
  const platform = pathname === '/admin' || pathname === '/admin/'
  const [recovering, setRecovering] = useState(params.get('recovery') === '1')
  const [dark, setDark] = useState(() => stored('pos-pro:dark', window.matchMedia('(prefers-color-scheme: dark)').matches))
  const online = useOnline()
  const rememberedOffline = useOfflineGrant(!online && !session ? preparedUser() ?? undefined : undefined)
  const toggleTheme = () => setDark((current) => !current)

  useEffect(() => {
    document.title = brandName
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    store('pos-pro:dark', dark)
  }, [dark])

  useEffect(() => {
    if (!auth) return
    const client = auth.auth
    const subscription = client.onAuthStateChange((event, current) => {
      if (event === 'PASSWORD_RECOVERY') setRecovering(true)
      setSession(current)
      setReady(true)
    })
    void client.getSession().then(({ error: sessionError }) => { if (sessionError) setError(sessionError) })
    const stopObserving = observeAndroidAuthLinks(async (code) => {
      const { data } = await client.getSession()
      if (data.session) return
      const result = await client.exchangeCodeForSession(code)
      if (result.error) throw result.error
      setError(null)
    }, () => setError(new Error('This email link could not be opened. Request a new link in the app and open it on the same device.')))
    return () => {
      stopObserving?.()
      subscription.data.subscription.unsubscribe()
    }
  }, [])

  if (!auth) return <EntryLayout><section className="entry-form">
    <h1>Set up your local environment</h1><p>Configure the Supabase URL and publishable key in the project environment, then restart the web server.</p>
    <div className="notice notice-error"><AlertCircle size={17} />Authentication service configuration is missing.</div>
  </section></EntryLayout>
  if (!platform && !online && !session && rememberedOffline && !recovering) return <ColdOfflineWorkspace grant={rememberedOffline} dark={dark} toggleTheme={toggleTheme} />
  if (!ready) return <EntryLayout><section className="entry-form"><Skeleton className="table-skeleton" /></section></EntryLayout>
  if (error && !session) return <EntryLayout><section className="entry-form"><h1>Sign-in unavailable</h1><ErrorNotice error={error} /><button className="button" type="button" onClick={() => { setError(null); setRecovering(false); setParams({}, { replace: true }) }}>Return to sign in</button></section></EntryLayout>
  if (recovering && session) return <SignIn recovery onRecoveryDone={() => { setRecovering(false); setParams({}, { replace: true }) }} />
  if (!session) return <SignIn key={platform ? 'platform' : 'workspace'} recovery={false} platform={platform} onRecoveryDone={() => {}} />
  if (platform) return <Suspense fallback={<EntryLayout><Skeleton className="table-skeleton" /></EntryLayout>}>
    <PlatformAdmin key={session.user.id} token={session.access_token} email={session.user.email ?? ''} dark={dark} toggleTheme={toggleTheme} />
  </Suspense>
  return <SessionWorkspace key={session.user.id} session={session} dark={dark} toggleTheme={toggleTheme} />
}

function Authenticated({ session, dark, toggleTheme }: { session: Session; dark: boolean; toggleTheme: () => void }) {
  const token = session.access_token
  const online = useOnline()
  const offlineGrant = useOfflineGrant(session.user.id)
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
  const offlineAccess = profile.data?.businesses.find(({ id }) => id === offlineGrant?.scope.business.id)?.checkoutAccess?.offline
  const prepared = offlineAccess !== false && offlineGrant?.scope.business.id === business?.id && offlineGrant?.warehouseId === warehouse?.id
    ? offlineGrant : undefined

  useEffect(() => {
    if (!online || !offlineGrant) return
    if (offlineAccess === false) {
      void forgetOfflineGrant(session.user.id).catch(() => undefined)
      return
    }
    const controller = new AbortController()
    const devicePath = endpoint(offlineGrant.scope.business.id, 'offline-sync/devices')
    void request<Array<{ id: string; approvedAt: string | null; revokedAt: string | null }>>(token, devicePath, { signal: controller.signal })
      .then((devices) => {
        if (controller.signal.aborted) return
        const device = devices.find(({ id }) => id === offlineGrant.deviceId)
        if (!device?.approvedAt || device.revokedAt) return forgetOfflineGrant(session.user.id)
      }).catch((error: unknown) => {
        if (error instanceof ApiError && [403, 404].includes(error.status)) void forgetOfflineGrant(session.user.id).catch(() => undefined)
      })
    return () => controller.abort()
  }, [offlineAccess, offlineGrant, online, session.user.id, token])

  function choose(next: typeof selection) {
    setSelection(next)
    store(selectionKey, next)
  }

  async function signOut() {
    setLogoutError(null)
    await forgetOfflineGrant(session.user.id).catch(() => undefined)
    const result = await auth?.auth.signOut({ scope: 'local' })
    if (result?.error) setLogoutError(result.error)
    else query.clear()
  }

  if (!online && !profile.data && offlineGrant) return <ColdOfflineWorkspace grant={offlineGrant} dark={dark} toggleTheme={toggleTheme} />
  if (profile.isPending) return <EntryLayout><section className="entry-form"><h1>Opening your workspace</h1>{online ? <Skeleton className="table-skeleton" /> : <p role="status">You are offline. Reconnect to verify this session and synchronize saved sales.</p>}</section></EntryLayout>
  if (profile.isError) return <EntryLayout><section className="entry-form"><h1>Workspace unavailable</h1><ErrorNotice error={profile.error} retry={() => void profile.refetch()} /><button className="button" type="button" onClick={() => void signOut()}>Sign out</button>{logoutError ? <ErrorNotice error={logoutError} /> : null}</section></EntryLayout>
  if (!business || createBusiness) return <Onboarding token={token} onCreated={(newBusiness) => {
    query.setQueryData<Profile>(identityKey, (current) => current ? { ...current, businesses: [...current.businesses, newBusiness] } : current)
    choose({ businessId: newBusiness.id })
    setCreateBusiness(false)
  }} onCancel={business ? () => setCreateBusiness(false) : undefined} onLogout={() => void signOut()} />
  if (!scope) return <EntryLayout><section className="entry-form"><h1>No branch access</h1><p>Your account needs access to a branch and warehouse to use this business.</p><button className="button" type="button" onClick={() => setCreateBusiness(true)}>Create a business</button><button className="text-button" type="button" onClick={() => void signOut()}>Sign out</button></section></EntryLayout>

  return <SaleSyncProvider key={business.id} token={token} userId={profile.data.id} businessId={business.id}
    enabled={business.permissions.includes('sales.write')} offlineGrant={prepared}>
    <Workspace key={`${business.id}:${scope.branch.id}:${scope.warehouse.id}`} user={profile.data} token={token} scope={scope} dark={dark} toggleTheme={toggleTheme}
      setBusiness={(businessId) => choose({ businessId })} setBranch={(branchId) => choose({ businessId: business.id, branchId })}
      setWarehouse={(warehouseId) => choose({ businessId: business.id, branchId: scope.branch.id, warehouseId })}
      startOnboarding={() => setCreateBusiness(true)} signOut={() => void signOut()} />
    {logoutError ? <div className="floating-notice"><ErrorNotice error={logoutError} retry={() => void signOut()} /></div> : null}
  </SaleSyncProvider>
}

function ColdOfflineWorkspace({ grant, dark, toggleTheme }: { grant: OfflineGrant; dark: boolean; toggleTheme: () => void }) {
  const [client] = useState(() => new QueryClient())
  const [ended, setEnded] = useState(false)
  const [error, setError] = useState<unknown>()
  const { warehouse } = grant.scope
  const branch = { ...grant.scope.branch, warehouses: [warehouse] }
  const business = { ...grant.scope.business, branches: [branch], role: 'Offline checkout', permissions: ['sales.write'] }
  const scope = { business, branch, warehouse }
  const user = { id: grant.userId, email: '', fullName: 'Offline checkout', businesses: [business] }
  async function endSession() {
    setEnded(true)
    try { await forgetOfflineGrant(grant.userId) }
    catch (caught) { setError(caught) }
  }
  if (ended) return <EntryLayout><section className="entry-form"><h1>Offline session ended</h1>
    <p>Reconnect to open your workspace.</p>{error ? <ErrorNotice error={error} /> : null}</section></EntryLayout>

  return <QueryClientProvider client={client}>
    <SaleSyncProvider token="" userId={user.id} businessId={business.id} enabled offlineOnly offlineGrant={grant}>
      <Workspace user={user} token="" scope={scope} dark={dark} toggleTheme={toggleTheme} offlineOnly
        setBusiness={() => {}} setBranch={() => {}} setWarehouse={() => {}} signOut={() => void endSession()} />
    </SaleSyncProvider>
  </QueryClientProvider>
}

const androidEmailPage = window.location.pathname === androidAuthPath
if (androidEmailPage) window.history.replaceState(null, '', androidAuthPath)
createRoot(document.getElementById('root')!).render(<StrictMode>{androidEmailPage
  ? <EntryLayout><section className="entry-form"><h1>Open {brandName} on Android</h1>
    <p>Open the email link on the Android device where you requested it, with app links enabled.</p></section></EntryLayout>
  : <BrowserRouter><App /></BrowserRouter>}</StrictMode>)
