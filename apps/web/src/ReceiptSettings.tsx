import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Settings } from 'lucide-react'
import { ApiError, endpoint, receiptContactLines, request, type Business } from './api'
import { ErrorNotice, Field, Skeleton } from './ui'

type ReceiptSettings = {
  header: string | null; footer: string | null; showContact: boolean
  paperWidth: 58 | 80; version: number
}
type Props = { token: string; business: Business; onDirty: (dirty: boolean) => void }

export default function ReceiptSettingsScreen({ token, business, onDirty }: Props) {
  const [savedVersion, setSavedVersion] = useState<number>()
  const settings = useQuery({
    queryKey: ['receipt-settings', business.id],
    queryFn: ({ signal }) => request<ReceiptSettings>(token, endpoint(business.id, 'receipt-settings'), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><Settings size={14} /> Settings</p>
      <h1>Invoice and receipt settings</h1>
      <p className="page-subtitle">Applied to sale and return receipts, printed receipts and receipt emails.</p>
    </div></div>
    <article className="card editor-card">
      {savedVersion !== undefined && savedVersion === settings.data?.version &&
        <p className="panel-notice" role="status">Receipt settings saved.</p>}
      {settings.isPending && <Skeleton className="table-skeleton" />}
      {settings.isError && <div className="panel-notice"><ErrorNotice error={settings.error} retry={() => void settings.refetch()} /></div>}
      {settings.data && <SettingsForm token={token} business={business} settings={settings.data} onDirty={onDirty}
        saved={setSavedVersion} reload={() => void settings.refetch()} key={settings.data.version} />}
    </article>
  </section>
}

function SettingsForm({ token, business, settings, onDirty, saved, reload }: Props & {
  settings: ReceiptSettings; saved: (version?: number) => void; reload: () => void
}) {
  const cache = useQueryClient()
  const [header, setHeader] = useState(settings.header ?? '')
  const [footer, setFooter] = useState(settings.footer ?? '')
  const [showContact, setShowContact] = useState(settings.showContact)
  const [paperWidth, setPaperWidth] = useState<58 | 80>(settings.paperWidth)
  const dirty = header !== (settings.header ?? '') || footer !== (settings.footer ?? '')
    || showContact !== settings.showContact || paperWidth !== settings.paperWidth
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])
  const save = useMutation({
    mutationFn: () => request<ReceiptSettings>(token, endpoint(business.id, 'receipt-settings'), {
      method: 'PUT',
      body: JSON.stringify({ header: header || null, footer: footer || null, showContact, paperWidth, version: settings.version }),
    }),
    onSuccess: async (updated) => {
      saved(updated.version)
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['receipt-settings', business.id] }),
        cache.invalidateQueries({ queryKey: ['profile'] }),
      ])
    },
  })
  const stale = save.error instanceof ApiError && save.error.code === 'RECEIPT_SETTINGS_CHANGED'
  const preview = [
    business.name,
    ...(header ? [header] : []),
    ...(showContact ? receiptContactLines({ ...business, receiptShowContact: true }) : []),
    `Sale ${'INV'}-000001`, '', 'Sample product', `SKU-1 · 1 · ${business.currency} 100.00`, '',
    `Total: ${business.currency} 100.00`, `Cash: ${business.currency} 100.00`,
    ...(footer ? ['', footer] : []),
  ].join('\n')

  return <form className="panel-notice phase3-form" onSubmit={(event) => {
    event.preventDefault()
    if (dirty && !save.isPending && !stale) save.mutate()
  }}>
    <fieldset className="form-grid" disabled={save.isPending || stale}>
      <Field label="Receipt header" wide>
        <input maxLength={200} value={header} placeholder="e.g. Wholesale and retail"
          onChange={(event) => { setHeader(event.target.value); saved(undefined) }} />
      </Field>
      <Field label="Receipt footer" wide>
        <input maxLength={500} value={footer} placeholder="e.g. Thank you for shopping with us"
          onChange={(event) => { setFooter(event.target.value); saved(undefined) }} />
      </Field>
      <Field label="Default paper width">
        <select value={paperWidth} onChange={(event) => { setPaperWidth(event.target.value === '80' ? 80 : 58); saved(undefined) }}>
          <option value={58}>58 mm</option>
          <option value={80}>80 mm</option>
        </select>
      </Field>
      <label className="menu-setting">
        <input type="checkbox" checked={showContact}
          onChange={(event) => { setShowContact(event.target.checked); saved(undefined) }} />
        Show business address, phone, email and tax number
      </label>
    </fieldset>
    <p className="page-subtitle">Contact details come from Business Profile. The paper width is the default for
      Android Bluetooth printing and can still be changed per print.</p>
    <Field label="Receipt preview" wide>
      <pre aria-label="Receipt preview">{preview}</pre>
    </Field>
    {save.isError && <ErrorNotice error={save.error} />}
    <div className="modal-actions">
      {stale
        ? <button type="button" className="button button-primary" onClick={reload}>Reload settings</button>
        : <button type="submit" className="button button-primary" disabled={!dirty || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save receipt settings'}</button>}
    </div>
  </form>
}
