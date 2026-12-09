import { useEffect, useState } from 'react'

type UpdateBridge = NonNullable<NonNullable<Window['posDesktop']>['updates']>
type UpdateState = Awaited<ReturnType<UpdateBridge['perform']>>

export function useDesktopUpdateVersion() {
  const bridge = window.posDesktop?.updates
  const [version, setVersion] = useState<string>()

  useEffect(() => {
    let active = true
    void bridge?.configuration().then((config) => {
      if (active) setVersion(config?.version)
    }).catch(() => { if (active) setVersion(undefined) })
    return () => { active = false }
  }, [bridge])
  return version
}

export function DesktopUpdates({ hasUnsaved, version }: { hasUnsaved: boolean; version?: string }) {
  const bridge = window.posDesktop?.updates
  const [update, setUpdate] = useState<UpdateState>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (!bridge || !version) return null

  const action = update?.kind === 'ready' ? 'install' : update?.kind === 'available' ? 'download' : 'check'
  const label = action === 'install' ? 'Restart and install' : action === 'download' ? 'Download update' : 'Check for updates'
  const blocked = action === 'install' && hasUnsaved
  const message = update?.kind === 'current' ? 'You have the latest version.'
    : update?.kind === 'available' ? `Version ${update.version} is available.`
      : update?.kind === 'ready' ? `Version ${update.version} is ready to install.`
        : update?.kind === 'restarting' ? 'Restarting to install the update…' : ''

  async function perform() {
    if (!bridge || busy || blocked) return
    setBusy(true)
    setError('')
    try {
      setUpdate(await bridge.perform(action))
    } catch {
      setError(action === 'check' ? 'Could not check for updates. Try again when connected.'
        : action === 'download' ? 'Could not download and verify the update. Try again.'
          : 'Could not start the verified installer. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="panel-notice">
    <div className="card-heading">
      <div><h2>Windows updates</h2><p>Installed version {version}</p></div>
      <button className="button" type="button" onClick={() => void perform()} disabled={busy || blocked || update?.kind === 'restarting'}>
        {busy ? 'Working…' : label}
      </button>
    </div>
    {message && <p role="status">{message}</p>}
    {blocked && <p>Save or discard your workspace changes before restarting.</p>}
    {error && <p role="alert">{error}</p>}
  </div>
}
