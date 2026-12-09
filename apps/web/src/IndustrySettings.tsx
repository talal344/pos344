import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Settings } from 'lucide-react'
import { ApiError, endpoint, request, type Business } from './api'
import { useIndustryRegistry, type IndustryRegistry } from './industry'
import { ErrorNotice, Field, Skeleton } from './ui'

type Configuration = { preset: string | null; category: string; modules: string[]; version: number }
type SettingsProps = { token: string; business: Business }

export default function IndustrySettings(props: SettingsProps) {
  const { token, business } = props
  const [savedVersion, setSavedVersion] = useState<number>()
  const registry = useIndustryRegistry(token)
  const settings = useQuery({
    queryKey: ['industry-settings', business.id],
    queryFn: ({ signal }) => request<Configuration>(token, endpoint(business.id, 'industry'), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Settings size={14} /> Administration</p><h1>Industry modules</h1></div></div>
    <article className="card">
      {savedVersion !== undefined && savedVersion === settings.data?.version && <p className="panel-notice" role="status">Industry settings saved.</p>}
      {(registry.isPending || settings.isPending) && <Skeleton className="table-skeleton" />}
      {registry.isError && <div className="panel-notice"><ErrorNotice error={registry.error} retry={() => void registry.refetch()} /></div>}
      {settings.isError && <div className="panel-notice"><ErrorNotice error={settings.error} retry={() => void settings.refetch()} /></div>}
      {registry.data && settings.data && <IndustryForm {...props} registry={registry.data} configuration={settings.data}
        saved={setSavedVersion} reload={() => void settings.refetch()} key={settings.data.version} />}
    </article>
  </section>
}

function IndustryForm({ token, business, registry, configuration, reload, saved }: SettingsProps & {
  registry: IndustryRegistry; configuration: Configuration; reload: () => void; saved: (version?: number) => void
}) {
  const cache = useQueryClient()
  const [preset, setPreset] = useState(configuration.preset ?? '')
  const [modules, setModules] = useState(configuration.modules)
  const primary = registry.presets.find(({ code }) => code === preset)?.moduleCode
  const selected = [...new Set(primary ? [...modules, primary] : modules)].sort()
  const dirty = preset !== configuration.preset || selected.join(',') !== [...configuration.modules].sort().join(',')
  const save = useMutation({
    mutationFn: () => request<{ version: number }>(token, endpoint(business.id, 'industry'), {
      method: 'PUT', body: JSON.stringify({ preset, modules: selected, version: configuration.version }),
    }),
    onSuccess: async ({ version }) => {
      saved(version)
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['industry-settings', business.id] }),
        cache.invalidateQueries({ queryKey: ['profile'] }),
      ])
    },
  })
  const stale = save.error instanceof ApiError && save.error.code === 'INDUSTRY_SETTINGS_CHANGED'

  return <form className="panel-notice phase3-form" onSubmit={(event) => {
    event.preventDefault()
    if (preset && dirty && !save.isPending && !stale) save.mutate()
  }}>
    <Field label="Primary industry"><select required value={preset} disabled={save.isPending || stale}
      onChange={(event) => { setPreset(event.target.value); saved(undefined) }}>
      {!configuration.preset && <option value="" disabled>{configuration.category} · Choose a preset</option>}
      {registry.presets.map(({ code, label }) => <option key={code} value={code}>{label}</option>)}
    </select></Field>
    <fieldset className="phase3-form" disabled={save.isPending || stale}>
      <legend>Enabled modules</legend>
      {registry.modules.map(({ code, label }) => <label key={code} className="flex items-center gap-2">
        <input type="checkbox" checked={selected.includes(code)} disabled={primary === code} onChange={(event) => {
          saved(undefined)
          setModules((current) => event.target.checked ? [...current, code] : current.filter((entry) => entry !== code))
        }} />
        {label}{primary === code ? ' (primary)' : ''}
      </label>)}
    </fieldset>
    {save.isError && <ErrorNotice error={save.error} />}
    <div>{stale ? <button type="button" className="button button-primary" onClick={reload}>Reload settings</button> :
      <button type="submit" className="button button-primary" disabled={!preset || !dirty || save.isPending}>Save industry settings</button>}</div>
  </form>
}
