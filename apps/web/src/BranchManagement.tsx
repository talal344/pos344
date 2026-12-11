import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Store } from 'lucide-react'
import { endpoint, request, type Business } from './api'
import { ErrorNotice, Field, Modal, Skeleton } from './ui'

type BranchRow = {
  id: string; name: string; code: string
  address: string | null; phone: string | null; warehouses: number
}

export default function BranchManagement({ token, business }: { token: string; business: Business }) {
  const [editing, setEditing] = useState<BranchRow | 'new'>()
  const branches = useQuery({
    queryKey: ['branches', business.id],
    queryFn: ({ signal }) => request<BranchRow[]>(token, endpoint(business.id, 'branches'), { signal }),
  })
  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><Store size={14} /> Administration</p>
      <h1>Branch management</h1>
      <p className="page-subtitle">Branches of {business.name}. A new branch starts with its first warehouse.</p>
    </div>
      <button className="button button-primary" type="button" onClick={() => setEditing('new')}>
        <Plus size={16} /> Add branch</button>
    </div>
    <article className="card">
      {branches.isPending && <Skeleton className="table-skeleton" />}
      {branches.isError && <div className="panel-notice"><ErrorNotice error={branches.error} retry={() => void branches.refetch()} /></div>}
      {branches.data && <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Branch</th><th>Code</th><th>Address</th><th>Phone</th><th className="numeric">Warehouses</th><th className="numeric">Action</th></tr></thead>
        <tbody>{branches.data.map((branch) => <tr key={branch.id}>
          <td className="table-primary">{branch.name}</td>
          <td>{branch.code}</td>
          <td>{branch.address ?? '—'}</td>
          <td>{branch.phone ?? '—'}</td>
          <td className="numeric">{branch.warehouses}</td>
          <td className="numeric"><button type="button" className="text-button"
            onClick={() => setEditing(branch)}>Edit</button></td>
        </tr>)}</tbody>
      </table></div>}
    </article>
    {editing && <BranchDialog token={token} business={business}
      branch={editing === 'new' ? undefined : editing} close={() => setEditing(undefined)} />}
  </section>
}

function BranchDialog({ token, business, branch, close }: {
  token: string; business: Business; branch?: BranchRow; close: () => void
}) {
  const cache = useQueryClient()
  const [error, setError] = useState<unknown>(null)
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => request<BranchRow>(token,
      endpoint(business.id, branch ? `branches/${branch.id}` : 'branches'),
      { method: branch ? 'PATCH' : 'POST', body: JSON.stringify(body) }),
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['branches', business.id] }),
        cache.invalidateQueries({ queryKey: ['profile'] }),
      ])
      close()
    },
    onError: setError,
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending) return
    const form = new FormData(event.currentTarget)
    const text = (name: string) => String(form.get(name) ?? '').trim() || null
    save.mutate({
      name: String(form.get('name') ?? '').trim(),
      code: String(form.get('code') ?? '').trim().toUpperCase(),
      address: text('address'),
      phone: text('phone'),
      ...(branch ? {} : { warehouseName: String(form.get('warehouseName') ?? '').trim() || 'Main Warehouse' }),
    })
  }

  return <Modal title={branch ? 'Edit branch' : 'Add branch'}
    description={branch ? 'Update the branch name, code and contact details.'
      : 'Create a branch together with its first warehouse.'}
    onClose={() => { if (!save.isPending) close() }}>
    <form onSubmit={submit}>
      <div className="panel-notice">{error ? <ErrorNotice error={error} /> : null}
        <fieldset disabled={save.isPending} className="form-grid">
          <Field label="Branch name"><input name="name" required maxLength={120} defaultValue={branch?.name} /></Field>
          <Field label="Branch code"><input name="code" required maxLength={16}
            pattern="[A-Za-z0-9][A-Za-z0-9-]{0,15}" defaultValue={branch?.code} /></Field>
          <Field label="Address" wide><input name="address" maxLength={500} defaultValue={branch?.address ?? ''} /></Field>
          <Field label="Phone"><input name="phone" maxLength={40} defaultValue={branch?.phone ?? ''} /></Field>
          {!branch && <Field label="First warehouse name"><input name="warehouseName" maxLength={120}
            defaultValue="Main Warehouse" /></Field>}
        </fieldset>
      </div>
      <div className="modal-actions">
        <button className="button" type="button" disabled={save.isPending} onClick={close}>Cancel</button>
        <button className="button button-primary" type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : branch ? 'Save branch' : 'Create branch'}</button>
      </div>
    </form>
  </Modal>
}
