import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Users } from 'lucide-react'
import { endpoint, request, type Business } from './api'
import { ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type Member = {
  userId: string; name: string | null; email: string
  roleId: string; roleName: string; status: 'active' | 'suspended'; isSelf: boolean
}
type RoleOption = { id: string; name: string }
type RolesResponse = { roles: RoleOption[]; permissions: string[] }

export default function UserManagement({ token, business }: { token: string; business: Business }) {
  const cache = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const members = useQuery({
    queryKey: ['members', business.id],
    queryFn: ({ signal }) => request<Member[]>(token, endpoint(business.id, 'members'), { signal }),
  })
  const roles = useQuery({
    queryKey: ['roles', business.id],
    queryFn: ({ signal }) => request<RolesResponse>(token, endpoint(business.id, 'roles'), { signal }),
  })
  const refresh = async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ['members', business.id] }),
      cache.invalidateQueries({ queryKey: ['roles', business.id] }),
      cache.invalidateQueries({ queryKey: ['profile'] }),
    ])
  }
  const update = useMutation({
    mutationFn: ({ userId, body }: { userId: string; body: Record<string, unknown> }) =>
      request(token, endpoint(business.id, `members/${userId}`), { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: refresh,
    onError: setError,
  })

  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><Users size={14} /> Administration</p>
      <h1>User management</h1>
      <p className="page-subtitle">People who can sign in to {business.name} and the role each one holds.</p>
    </div>
      <button className="button button-primary" type="button" onClick={() => { setError(null); setAdding(true) }}>
        <Plus size={16} /> Add user</button>
    </div>
    <article className="card">
      {error ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
      {(members.isPending || roles.isPending) && <Skeleton className="table-skeleton" />}
      {members.isError && <div className="panel-notice"><ErrorNotice error={members.error} retry={() => void members.refetch()} /></div>}
      {members.data && roles.data && <div className="table-scroll"><table className="data-table">
        <thead><tr><th>User</th><th>Role</th><th>Status</th><th className="numeric">Action</th></tr></thead>
        <tbody>{members.data.map((member) => <tr key={member.userId}>
          <td className="table-primary">{member.name ?? member.email}
            {member.isSelf && <> <small>(you)</small></>}
            {member.name && <><br /><small>{member.email}</small></>}</td>
          <td><select aria-label={`Role for ${member.email}`} value={member.roleId} disabled={update.isPending}
            onChange={(event) => { setError(null); update.mutate({ userId: member.userId, body: { roleId: event.target.value } }) }}>
            {roles.data.roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select></td>
          <td><Status value={member.status} /></td>
          <td className="numeric">
            {member.status === 'active'
              ? <button type="button" className="text-button" disabled={update.isPending || member.isSelf}
                  title={member.isSelf ? 'You cannot suspend your own membership' : undefined}
                  onClick={() => { setError(null); update.mutate({ userId: member.userId, body: { status: 'suspended' } }) }}>
                  Suspend</button>
              : <button type="button" className="text-button" disabled={update.isPending}
                  onClick={() => { setError(null); update.mutate({ userId: member.userId, body: { status: 'active' } }) }}>
                  Reactivate</button>}
          </td>
        </tr>)}</tbody>
      </table></div>}
    </article>
    {adding && roles.data && <AddMemberDialog token={token} business={business} roles={roles.data.roles}
      close={() => setAdding(false)} saved={async () => { await refresh(); setAdding(false) }} />}
  </section>
}

function AddMemberDialog({ token, business, roles, close, saved }: {
  token: string; business: Business; roles: RoleOption[]; close: () => void; saved: () => Promise<void>
}) {
  const [error, setError] = useState<unknown>(null)
  const add = useMutation({
    mutationFn: (body: { email: string; roleId: string }) =>
      request(token, endpoint(business.id, 'members'), { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: saved,
    onError: setError,
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (add.isPending) return
    const form = new FormData(event.currentTarget)
    add.mutate({
      email: String(form.get('email') ?? '').trim(),
      roleId: String(form.get('roleId') ?? ''),
    })
  }

  return <Modal title="Add user"
    description="The person must already have a POS Pro account with this email. Ask them to sign up first, then add them here."
    onClose={() => { if (!add.isPending) close() }}>
    <form onSubmit={submit}>
      <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
        <fieldset disabled={add.isPending} className="form-grid">
          <Field label="Email" wide><input name="email" type="email" required maxLength={254} /></Field>
          <Field label="Role" wide><select name="roleId" required
            defaultValue={roles.find((role) => role.name === 'Cashier')?.id ?? roles[0]?.id}>
            {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
          </select></Field>
        </fieldset>
      </div>
      <div className="modal-actions">
        <button className="button" type="button" disabled={add.isPending} onClick={close}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={add.isPending}>
          {add.isPending ? 'Adding…' : 'Add user'}</button>
      </div>
    </form>
  </Modal>
}
