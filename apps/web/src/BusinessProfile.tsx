import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Settings } from 'lucide-react'
import { ApiError, endpoint, request, type Business } from './api'
import { ErrorNotice, Field, Skeleton } from './ui'

type Profile = {
  name: string; country: string; currency: string; timeZone: string
  address: string | null; phone: string | null; email: string | null
  taxNumber: string | null; invoicePrefix: string; version: number
}
type Props = { token: string; business: Business; onDirty: (dirty: boolean) => void }

export default function BusinessProfile({ token, business, onDirty }: Props) {
  const [savedVersion, setSavedVersion] = useState<number>()
  const profile = useQuery({
    queryKey: ['business-profile', business.id],
    queryFn: ({ signal }) => request<Profile>(token, endpoint(business.id, 'profile'), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><Settings size={14} /> Settings</p>
      <h1>Business profile</h1>
      <p className="page-subtitle">These details identify the business on receipts and invoices.</p>
    </div></div>
    <article className="card editor-card">
      {savedVersion !== undefined && savedVersion === profile.data?.version &&
        <p className="panel-notice" role="status">Business profile saved.</p>}
      {profile.isPending && <Skeleton className="table-skeleton" />}
      {profile.isError && <div className="panel-notice"><ErrorNotice error={profile.error} retry={() => void profile.refetch()} /></div>}
      {profile.data && <ProfileForm token={token} business={business} profile={profile.data} onDirty={onDirty}
        saved={setSavedVersion} reload={() => void profile.refetch()} key={profile.data.version} />}
    </article>
  </section>
}

function ProfileForm({ token, business, profile, onDirty, saved, reload }: Props & {
  profile: Profile; saved: (version?: number) => void; reload: () => void
}) {
  const cache = useQueryClient()
  const [values, setValues] = useState({
    name: profile.name, country: profile.country, timeZone: profile.timeZone,
    address: profile.address ?? '', phone: profile.phone ?? '', email: profile.email ?? '',
    taxNumber: profile.taxNumber ?? '', invoicePrefix: profile.invoicePrefix,
  })
  const dirty = values.name !== profile.name || values.country !== profile.country
    || values.timeZone !== profile.timeZone || values.address !== (profile.address ?? '')
    || values.phone !== (profile.phone ?? '') || values.email !== (profile.email ?? '')
    || values.taxNumber !== (profile.taxNumber ?? '') || values.invoicePrefix !== profile.invoicePrefix
  useEffect(() => { onDirty(dirty) }, [dirty, onDirty])
  const save = useMutation({
    mutationFn: () => request<Profile>(token, endpoint(business.id, 'profile'), {
      method: 'PUT',
      body: JSON.stringify({
        name: values.name, country: values.country, timeZone: values.timeZone,
        address: values.address || null, phone: values.phone || null, email: values.email || null,
        taxNumber: values.taxNumber || null, invoicePrefix: values.invoicePrefix, version: profile.version,
      }),
    }),
    onSuccess: async (updated) => {
      saved(updated.version)
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['business-profile', business.id] }),
        cache.invalidateQueries({ queryKey: ['profile'] }),
      ])
    },
  })
  const stale = save.error instanceof ApiError && save.error.code === 'PROFILE_CHANGED'
  const update = (field: keyof typeof values) => (event: { target: { value: string } }) => {
    setValues((current) => ({ ...current, [field]: event.target.value }))
    saved(undefined)
  }
  const zones = Intl.supportedValuesOf('timeZone')

  return <form className="panel-notice phase3-form" onSubmit={(event) => {
    event.preventDefault()
    if (dirty && !save.isPending && !stale) save.mutate()
  }}>
    <fieldset className="form-grid" disabled={save.isPending || stale}>
      <Field label="Business name"><input required maxLength={120} value={values.name} onChange={update('name')} /></Field>
      <Field label="Invoice prefix"><input required maxLength={12} pattern="[A-Z0-9][A-Z0-9-]{0,11}"
        value={values.invoicePrefix} onChange={(event) => update('invoicePrefix')({ target: { value: event.target.value.toUpperCase() } })} /></Field>
      <Field label="Address" wide><input maxLength={500} value={values.address} onChange={update('address')} /></Field>
      <Field label="Phone"><input maxLength={40} value={values.phone} onChange={update('phone')} /></Field>
      <Field label="Email"><input type="email" maxLength={254} value={values.email} onChange={update('email')} /></Field>
      <Field label="Tax number"><input maxLength={120} value={values.taxNumber} onChange={update('taxNumber')} /></Field>
      <Field label="Country code"><input required maxLength={2} pattern="[A-Z]{2}" value={values.country}
        onChange={(event) => update('country')({ target: { value: event.target.value.toUpperCase() } })} /></Field>
      <Field label="Time zone"><select required value={values.timeZone} onChange={update('timeZone')}>
        {zones.includes(values.timeZone) ? null : <option value={values.timeZone}>{values.timeZone}</option>}
        {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
      </select></Field>
      <Field label="Currency"><input value={profile.currency} disabled /></Field>
    </fieldset>
    <p className="page-subtitle">Currency is fixed at onboarding because recorded amounts are stored in its minor units.
      A new invoice prefix applies to future sales only.</p>
    {save.isError && <ErrorNotice error={save.error} />}
    <div className="modal-actions">
      {stale
        ? <button type="button" className="button button-primary" onClick={reload}>Reload profile</button>
        : <button type="submit" className="button button-primary" disabled={!dirty || save.isPending}>
            {save.isPending ? 'Saving…' : 'Save profile'}</button>}
    </div>
  </form>
}
