import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ShieldCheck } from 'lucide-react'
import { businessDate, endpoint, localDay, request, type Business, type Page } from './api'
import { TablePage } from './InventoryCommon'
import { Field } from './ui'

type AuditEntry = {
  id: string; actorId: string; actorName: string | null; actorEmail: string
  action: string; entityType: string; entityId: string | null
  details: Record<string, unknown>; createdAt: string
}
type AuditPage = Page<AuditEntry> & {
  actors: Array<{ id: string; name: string | null; email: string }>
  actions: string[]
  entityTypes: string[]
}

function detailText(details: Record<string, unknown>): string {
  const entries = Object.entries(details)
  if (!entries.length) return ''
  return entries.map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`).join(' · ')
}

export default function AuditLogs({ token, business }: { token: string; business: Business }) {
  const today = localDay(business.timeZone)
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [through, setThrough] = useState(today)
  const [actorId, setActorId] = useState('')
  const [action, setAction] = useState('')
  const [entityType, setEntityType] = useState('')
  const [page, setPage] = useState(1)
  const filters = {
    from, through,
    ...(actorId && { actorId }), ...(action && { action }), ...(entityType && { entityType }),
  }
  const logs = useQuery({
    queryKey: ['audit-logs', business.id, filters, page],
    queryFn: ({ signal }) => request<AuditPage>(token, endpoint(business.id, 'audit-logs', { ...filters, page }), { signal }),
  })

  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><ShieldCheck size={14} /> Administration</p>
      <h1>Audit logs</h1>
      <p className="page-subtitle">Who did what in {business.name}, newest first. Read-only.</p>
    </div></div>
    <article className="card">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => event.preventDefault()}>
        <Field label="From"><input type="date" required max={through} value={from}
          onChange={(event) => { setFrom(event.target.value); setPage(1) }} /></Field>
        <Field label="Through"><input type="date" required min={from} max={today} value={through}
          onChange={(event) => { setThrough(event.target.value); setPage(1) }} /></Field>
        <Field label="User"><select value={actorId} onChange={(event) => { setActorId(event.target.value); setPage(1) }}>
          <option value="">All users</option>
          {logs.data?.actors.map((actor) => <option key={actor.id} value={actor.id}>
            {actor.name ?? actor.email}</option>)}
        </select></Field>
        <Field label="Action"><select value={action} onChange={(event) => { setAction(event.target.value); setPage(1) }}>
          <option value="">All actions</option>
          {logs.data?.actions.map((value) => <option key={value} value={value}>{value}</option>)}
        </select></Field>
        <Field label="Record type"><select value={entityType} onChange={(event) => { setEntityType(event.target.value); setPage(1) }}>
          <option value="">All record types</option>
          {logs.data?.entityTypes.map((value) => <option key={value} value={value}>{value}</option>)}
        </select></Field>
      </form>
      <TablePage data={logs.data} loading={logs.isPending} error={logs.error}
        retry={() => void logs.refetch()} page={page} setPage={setPage}
        headers={['When', 'User', 'Action', 'Record', 'Details']}
        render={logs.data?.items.map((entry) => <tr key={entry.id}>
          <td>{businessDate(entry.createdAt, business.timeZone)}</td>
          <td>{entry.actorName ?? entry.actorEmail}
            {entry.actorName && <><br /><small>{entry.actorEmail}</small></>}</td>
          <td>{entry.action}</td>
          <td>{entry.entityType}{entry.entityId && <><br /><small>{entry.entityId.slice(0, 8)}…</small></>}</td>
          <td>{detailText(entry.details)}</td>
        </tr>)} />
    </article>
  </section>
}
