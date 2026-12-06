import * as Dialog from '@radix-ui/react-dialog'
import { AlertCircle, Layers3, PackageOpen, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { brandName, errorMessage } from './api'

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

export function Empty({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <div className="empty-state"><span className="empty-icon"><PackageOpen size={23} /></span>
    <strong>{title}</strong>{description && <p>{description}</p>}{action}
  </div>
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} role="status" aria-label="Loading" />
}

export function Modal({ title, description, children, onClose, className = '' }: {
  title: string; description: string; children: ReactNode; onClose: () => void; className?: string
}) {
  return <Dialog.Root open onOpenChange={(open) => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="dialog-overlay" />
      <Dialog.Content className={`dialog-content ${className}`}>
        <div className="dialog-heading">
          <div><Dialog.Title>{title}</Dialog.Title><Dialog.Description>{description}</Dialog.Description></div>
          <Dialog.Close className="icon-button" aria-label="Close dialog"><X size={19} /></Dialog.Close>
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
