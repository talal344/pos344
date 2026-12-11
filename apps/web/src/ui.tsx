import * as Dialog from '@radix-ui/react-dialog'
import { AlertCircle, Layers3, PackageOpen, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { brandName, errorMessage } from './api'
import { androidPrinter, hasAndroidPrinter, isAndroidApp } from './android'

export function Mark({ className = '' }: { className?: string }) {
  return <span className={`brand-mark ${className}`} aria-hidden="true">
    {import.meta.env.VITE_APP_LOGO_URL ? <img alt="" src={import.meta.env.VITE_APP_LOGO_URL} /> : <Layers3 size={20} strokeWidth={2.2} />}
  </span>
}

export function Wordmark() {
  return <span className="wordmark"><Mark /><span>{brandName}</span></span>
}

export function ErrorNotice({ error, retry }: { error: unknown; retry?: () => void }) {
  return <div className="notice notice-error" role="alert">
    <AlertCircle size={18} />
    <span>{errorMessage(error)}</span>
    {retry && <button className="button button-sm" type="button" onClick={retry}>Try again</button>}
  </div>
}

export function PrintButton({ children, receiptText, defaultPaper = 58 }: { children: ReactNode; receiptText?: string; defaultPaper?: 58 | 80 }) {
  const [printing, setPrinting] = useState(false)
  const [error, setError] = useState<unknown>()
  const [selectPrinter, setSelectPrinter] = useState(false)

  async function print() {
    if (isAndroidApp) {
      setSelectPrinter(true)
      return
    }
    if (!window.posDesktop) {
      window.print()
      return
    }
    setPrinting(true)
    setError(undefined)
    try {
      const result = await window.posDesktop.printDocument()
      if (result.error) setError(new Error(result.error))
    } catch (caught) {
      setError(caught)
    } finally {
      setPrinting(false)
    }
  }

  if (isAndroidApp && (!hasAndroidPrinter || !receiptText)) return null
  return <>
    {error ? <ErrorNotice error={error} /> : null}
    <button type="button" className="button button-primary" disabled={printing} onClick={() => void print()}>{children}</button>
    {selectPrinter && receiptText && <BluetoothPrintDialog text={receiptText} defaultPaper={defaultPaper} close={() => setSelectPrinter(false)} />}
  </>
}

function BluetoothPrintDialog({ text, defaultPaper, close }: { text: string; defaultPaper: 58 | 80; close: () => void }) {
  const [devices, setDevices] = useState<Array<{ name: string; address: string }>>()
  const [address, setAddress] = useState('')
  const [paper, setPaper] = useState<58 | 80>(defaultPaper)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<unknown>()

  async function findPrinters() {
    setBusy(true)
    setError(undefined)
    setDevices(undefined)
    setAddress('')
    try { setDevices((await androidPrinter.paired()).devices) }
    catch (caught) { setError(caught) }
    finally { setBusy(false) }
  }

  async function printReceipt() {
    if (busy || sent || !address) return
    setBusy(true)
    setError(undefined)
    try {
      await androidPrinter.print({ address, text, paper })
      setSent(true)
    } catch (caught) { setError(caught) }
    finally { setBusy(false) }
  }

  return <Modal title="Bluetooth receipt printer" description="Choose a paired Bluetooth Classic ESC/POS printer."
    closeDisabled={busy} onClose={close}>
    <div className="panel-notice space-y-3">
      <button type="button" className="button" disabled={busy || sent} onClick={() => void findPrinters()}>
        {devices ? 'Refresh paired devices' : 'Find paired devices'}
      </button>
      {devices?.length === 0 && <p>Pair your printer in Android settings, then refresh paired devices.</p>}
      {!!devices?.length && <div className="form-grid">
        <Field label="Paired printer"><select disabled={busy || sent} value={address} onChange={(event) => setAddress(event.target.value)}>
          <option value="">Choose a printer</option>
          {devices.map((device) => <option key={device.address} value={device.address}>{device.name} · {device.address.slice(-5)}</option>)}
        </select></Field>
        <Field label="Paper width"><select disabled={busy || sent} value={paper} onChange={(event) => setPaper(event.target.value === '80' ? 80 : 58)}>
          <option value={58}>58 mm</option><option value={80}>80 mm</option>
        </select></Field>
      </div>}
      {error ? <ErrorNotice error={error} /> : null}
      {sent && <p role="status">Receipt sent to the printer.</p>}
    </div>
    <div className="modal-actions">
      <button type="button" className="button" disabled={busy} onClick={close}>Close</button>
      <button type="button" className="button button-primary" disabled={busy || sent || !address} onClick={() => void printReceipt()}>Send receipt</button>
    </div>
  </Modal>
}

export function Empty({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <div className="empty-state"><span className="empty-icon"><PackageOpen size={23} /></span>
    <strong>{title}</strong>{description && <p>{description}</p>}{action}
  </div>
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} role="status" aria-label="Loading" />
}

export function Modal({ title, description, children, onClose, className = '', closeDisabled = false }: {
  title: string; description: string; children: ReactNode; onClose: () => void; className?: string; closeDisabled?: boolean
}) {
  return <Dialog.Root open onOpenChange={(open) => { if (!open && !closeDisabled) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className={`dialog-content ${className}`}>
        <div className="dialog-heading">
          <div><Dialog.Title>{title}</Dialog.Title><Dialog.Description>{description}</Dialog.Description></div>
          <Dialog.Close className="icon-button" aria-label="Close dialog" disabled={closeDisabled}><X size={19} /></Dialog.Close>
        </div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

export function Field({ label, children, error, wide = false }: {
  label: string; children: ReactNode; error?: string; wide?: boolean
}) {
  return <label className={`field ${wide ? 'field-wide' : ''}`}><span>{label}</span>{children}
    {error && <small className="field-error">{error}</small>}
  </label>
}

export function Status({ value }: { value: string }) {
  return <span className={`status-pill status-${value.toLowerCase()}`}><span />{value.replaceAll('_', ' ')}</span>
}
