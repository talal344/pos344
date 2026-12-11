import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, ShieldCheck } from 'lucide-react'
import { endpoint, request, type Business } from './api'
import { ErrorNotice, Field, Modal, Skeleton } from './ui'

type Role = {
  id: string; name: string; system: boolean; memberCount: number; permissions: string[]
}
type RolesResponse = { roles: Role[]; permissions: string[] }

function permissionLabel(key: string): string {
  const [area, action] = key.split('.')
  const title = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)
  return `${title(area ?? key)} · ${title(action ?? '')}`
}

export default function RolesPermissions({ token, business }: { token: string; business: Business }) {
  const cache = useQueryClient()
  const [editing, setEditing] = useState<Role | 'new'>()
  const [error, setError] = useState<unknown>(null)
  const roles = useQuery({
    queryKey: ['roles', business.id],
    queryFn: ({ signal }) => request<RolesResponse>(token, endpoint(business.id, 'roles'), { signal }),
  })
  const refresh = async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ['roles', business.id] }),
      cache.invalidateQueries({ queryKey: ['members', business.id] }),
      cache.invalidateQueries({ queryKey: ['profile'] }),
    ])
  }
  const remove = useMutation({
    mutationFn: (roleId: string) =>
      request(token, endpoint(business.id, `roles/${roleId}`), { method: 'DELETE' }),
    onSuccess: refresh,
    onError: setError,
  })

  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><ShieldCheck size={14} /> Administration</p>
      <h1>Roles and permissions</h1>
      <p className="page-subtitle">What each role can do in {business.name}. Built-in roles keep their names;
        their permissions can be adjusted, and Business Owner always keeps settings access.</p>
    </div>
      <button className="button button-primary" type="button" onClick={() => { setError(null); setEditing('new') }}>
        <Plus size={16} /> Add role</button>
    </div>
    <article className="card">
      {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
      {roles.isPending && <Skeleton className="table-skeleton" />}
      {roles.isError && <div className="panel-notice"><ErrorNotice error={roles.error} retry={() => void roles.refetch()} /></div>}
      {roles.data && <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Role</th><th>Type</th><th className="numeric">Members</th>
          <th className="numeric">Permissions</th><th className="numeric">Actions</th></tr></thead>
        <tbody>{roles.data.roles.map((role) => <tr key={role.id}>
          <td className="table-primary">{role.name}</td>
          <td>{role.system ? 'Built-in' : 'Custom'}</td>
          <td className="numeric">{role.memberCount}</td>
          <td className="numeric">{role.permissions.length}</td>
          <td className="numeric">
            <button type="button" className="text-button" onClick={() => { setError(null); setEditing(role) }}>Edit</button>
            {!role.system && <button type="button" className="text-button" disabled={remove.isPending}
              onClick={() => { setError(null); remove.mutate(role.id) }}>Delete</button>}
          </td>
        </tr>)}</tbody>
      </table></div>}
    </article>
    {editing && roles.data && <RoleDialog token={token} business={business}
      role={editing === 'new' ? undefined : editing} catalog={roles.data.permissions}
      close={() => setEditing(undefined)} saved={async () => { await refresh(); setEditing(undefined) }} />}
  </section>
}

function RoleDialog({ token, business, role, catalog, close, saved }: {
  token: string; business: Business; role?: Role; catalog: string[]
  close: () => void; saved: () => Promise<void>
}) {
  const [name, setName] = useState(role?.name ?? '')
  const [selected, setSelected] = useState<string[]>(role?.permissions ?? [])
  const [error, setError] = useState<unknown>(null)
  const save = useMutation({
    mutationFn: () => request(token, endpoint(business.id, role ? `roles/${role.id}` : 'roles'), {
      method: role ? 'PATCH' : 'POST',
      body: JSON.stringify({ name: name.trim(), permissions: selected }),
    }),
    onSuccess: saved,
    onError: setError,
  })
  const ownerLocked = role?.name === 'Business Owner'

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!save.isPending && name.trim()) save.mutate()
  }

  return <Modal title={role ? `Edit role — ${role.name}` : 'Add role'}
    description={role?.system
      ? 'Built-in roles keep their name. Permission changes apply to members immediately.'
      : 'Name the role and choose what its members can do.'}
    onClose={() => { if (!save.isPending) close() }}>
    <form onSubmit={submit}>
      <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
        <fieldset disabled={save.isPending} className="phase3-form">
          <Field label="Role name"><input required maxLength={120} value={name}
            disabled={role?.system} onChange={(event) => setName(event.target.value)} /></Field>
          <fieldset className="phase3-form">
            <legend>Permissions</legend>
            {catalog.map((key) => {
              const locked = ownerLocked && key === 'settings.manage'
              return <label key={key} className="menu-setting">
                <input type="checkbox" checked={selected.includes(key)} disabled={locked}
                  onChange={(event) => setSelected((current) => event.target.checked
                    ? [...current, key] : current.filter((entry) => entry !== key))} />
                <span>{permissionLabel(key)} <small>({key})</small>
                  {locked && <small> — always kept for Business Owner</small>}</span>
              </label>
            })}
          </fieldset>
        </fieldset>
      </div>
      <div className="modal-actions">
        <button className="button" type="button" disabled={save.isPending} onClick={close}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={save.isPending || !name.trim()}>
          {save.isPending ? 'Saving…' : role ? 'Save role' : 'Create role'}</button>
      </div>
    </form>
  </Modal>
}
