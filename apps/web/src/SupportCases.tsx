import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgeHelp } from 'lucide-react'
import { ApiError, businessDate, endpoint, request } from './api'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'

type StatusFilter = 'open' | 'resolved' | 'all'
type Case = { id: string; businessName: string; subject: string; status: 'open' | 'resolved'; version: number; updatedAt: string }
type Action = 'message' | 'resolve' | 'reopen'
type Event = { version: number; author: 'business' | 'platform'; action: Action; message: string; createdAt: string }
type History = Case & { events: Event[]; nextBefore: number | null }
type Connection = { token: string; path: string; zone: string }
type Update = { requestId: string; version: number; action: Action; message: string }

export default function SupportCases({ token, businessId, timeZone = 'UTC', startNew = false }: { token: string; businessId?: string; timeZone?: string; startNew?: boolean }) {
  const [status, setStatus] = useState<StatusFilter>('open')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState('')
  const [creating, setCreating] = useState(startNew)
  const client = useQueryClient()
  const path = businessId ? endpoint(businessId, 'support/cases') : '/platform/support/cases'
  const cases = useQuery({ queryKey: [path, status, page], queryFn: ({ signal }) => request<{ items: Case[]; hasMore: boolean }>(
    token, `${path}?${new URLSearchParams({ status, page: String(page) })}`, { signal }) })
  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><BadgeHelp size={14} />{businessId ? 'Help' : 'Platform'}</p><h1>Support cases</h1></div>
      {businessId && <button type="button" className="button button-primary" onClick={() => setCreating(true)}>New support case</button>}
    </div>
    <article className="card">
      <div className="table-toolbar"><select aria-label="Case status" value={status}
        onChange={(event) => { setStatus(event.target.value as StatusFilter); setPage(1) }}>
        <option value="open">Open cases</option><option value="resolved">Resolved cases</option><option value="all">All cases</option>
      </select></div>
      {cases.isPending && <Skeleton className="table-skeleton" />}
      {cases.isError && <ErrorNotice error={cases.error} retry={() => void cases.refetch()} />}
      {cases.data?.items.length === 0 && <Empty title="No cases on this page" />}
      {!!cases.data?.items.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Subject</th>{!businessId && <th scope="col">Business</th>}<th scope="col">Status</th><th scope="col">Updated</th></tr></thead>
        <tbody>{cases.data.items.map((item) => <tr key={item.id}>
          <td><button type="button" className="text-button" onClick={() => setSelected(item.id)}>{item.subject}</button></td>
          {!businessId && <td>{item.businessName}</td>}<td><Status value={item.status} /></td><td>{businessDate(item.updatedAt, timeZone)}</td>
        </tr>)}</tbody>
      </table></div>}
      {(page > 1 || cases.data?.hasMore) && <div className="table-toolbar">
        <button type="button" className="button button-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page}</span><button type="button" className="button button-sm" disabled={!cases.data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </article>
    {creating && <NewCase token={token} path={path} close={() => setCreating(false)} onSaved={(id) => {
      void client.invalidateQueries({ queryKey: [path] })
      setCreating(false)
      setSelected(id)
    }} />}
    {selected && <Conversation key={selected} token={token} path={path} zone={timeZone} id={selected} close={() => setSelected('')} />}
  </section>
}

function NewCase({ token, path, close, onSaved }: Omit<Connection, 'zone'> & { close: () => void; onSaved: (id: string) => void }) {
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const command = useRef<{ id: string; subject: string; message: string }>(undefined)
  const create = useMutation({
    mutationFn: (body: NonNullable<typeof command.current>) => request<{ id: string }>(token, path, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: ({ id }) => onSaved(id),
  })
  const valid = subject.trim().length >= 3 && !!message.trim()
  return <Modal title="New support case" description="Describe the issue for the platform support team." onClose={close} closeDisabled={create.isPending}>
    <form className="space-y-3" onSubmit={(event) => {
      event.preventDefault()
      if (!valid || create.isPending) return
      if (command.current?.subject !== subject.trim() || command.current?.message !== message.trim()) {
        command.current = { id: crypto.randomUUID(), subject: subject.trim(), message: message.trim() }
      }
      create.mutate(command.current)
    }}>
      <Field label="Subject"><input required minLength={3} maxLength={120} value={subject} disabled={create.isPending}
        onChange={(event) => setSubject(event.target.value)} /></Field>
      <Field label="Message"><textarea required rows={5} maxLength={2000} value={message} disabled={create.isPending}
        onChange={(event) => setMessage(event.target.value)} /></Field>
      {create.isError && <ErrorNotice error={create.error} />}
      <button type="submit" className="button button-primary" disabled={!valid || create.isPending}>Open support case</button>
    </form>
  </Modal>
}

function Conversation({ token, path, zone, id, close }: Connection & { id: string; close: () => void }) {
  const client = useQueryClient()
  const [before, setBefore] = useState<number | null>(null)
  const [action, setAction] = useState<Action>('message')
  const [message, setMessage] = useState('')
  const command = useRef<Update>(undefined)
  const conversation = useQuery({ queryKey: [path, 'history', id, before], queryFn: ({ signal }) => request<History>(
    token, `${path}/${id}${before === null ? '' : `?before=${before}`}`, { signal }) })
  const save = useMutation({
    mutationFn: (body: Update) => request(token, `${path}/${id}/events`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: async () => {
      setMessage('')
      setAction('message')
      command.current = undefined
      await client.invalidateQueries({ queryKey: [path] })
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'SUPPORT_CASE_CHANGED') {
        void client.invalidateQueries({ queryKey: [path] })
      }
    },
  })
  const data = conversation.data
  const nextAction = data?.status === 'resolved' ? 'reopen' : action === 'resolve' ? 'resolve' : 'message'
  return <Modal title={data?.subject ?? 'Support case'} description={data?.businessName ?? 'Support conversation'} onClose={close} closeDisabled={save.isPending}>
    {conversation.isPending && <Skeleton />}
    {conversation.isError && <ErrorNotice error={conversation.error} retry={() => void conversation.refetch()} />}
    {data && <>
      <Status value={data.status} />
      <ol className="panel-notice space-y-3">{[...data.events].reverse().map((entry) => <li key={entry.version}>
        <p><strong>{entry.author === 'business' ? 'Business' : 'Support team'}</strong> · {businessDate(entry.createdAt, zone)}
          {entry.action === 'resolve' ? ' · Resolved case' : entry.action === 'reopen' ? ' · Reopened case' : ''}</p>
        <p className="whitespace-pre-wrap break-words">{entry.message}</p>
      </li>)}</ol>
      <div className="page-actions flex-wrap">
        {before !== null && <button type="button" className="button button-sm" onClick={() => setBefore(null)}>Latest messages</button>}
        {data.nextBefore !== null && <button type="button" className="button button-sm" onClick={() => setBefore(data.nextBefore)}>Older messages</button>}
      </div>
      {before === null && <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault()
        const text = message.trim()
        if (!text || save.isPending) return
        if (command.current?.version !== data.version || command.current.action !== nextAction || command.current.message !== text) {
          command.current = { requestId: crypto.randomUUID(), version: data.version, action: nextAction, message: text }
        }
        save.mutate(command.current)
      }}>
        {data.status === 'open' && <Field label="Action"><select value={nextAction} disabled={save.isPending}
          onChange={(event) => setAction(event.target.value as Action)}><option value="message">Reply</option><option value="resolve">Resolve case</option></select></Field>}
        <Field label="Message"><textarea required rows={3} maxLength={2000} value={message} disabled={save.isPending}
          onChange={(event) => setMessage(event.target.value)} /></Field>
        {save.isError && <ErrorNotice error={save.error} />}
        <button type="submit" className="button button-primary" disabled={!message.trim() || save.isPending}>
          {nextAction === 'reopen' ? 'Reopen case' : nextAction === 'resolve' ? 'Resolve case' : 'Send reply'}
        </button>
      </form>}
    </>}
  </Modal>
}
