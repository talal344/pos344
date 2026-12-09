import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Search, ShieldCheck } from 'lucide-react'
import { calendarDay, endpoint, request, type WorkspaceScope } from './api'
import { SaleReceiptLookup } from './Sales'
import { OpenWarrantyClaim } from './WarrantyClaims'
import { Empty, ErrorNotice, Skeleton, Status } from './ui'

type Warranty = {
  saleId: string; receiptNumber: string; serial: string; productName: string; sku: string
  soldOn: string; coveredThrough: string | null; warrantyDays: number | null
  status: 'active' | 'expired' | 'returned' | 'unrecorded'
}
const statusLabel = { active: 'Active', expired: 'Expired', returned: 'Returned', unrecorded: 'Unrecorded' }

export default function ElectronicsWarranties({ token, scope, openClaims }: { token: string; scope: WorkspaceScope; openClaims: () => void }) {
  const [input, setInput] = useState('')
  const [serial, setSerial] = useState('')
  const [page, setPage] = useState(1)
  const [receipt, setReceipt] = useState<string>()
  const [device, setDevice] = useState<Warranty>()
  const [claimRecorded, setClaimRecorded] = useState(false)
  const { business } = scope
  const records = useQuery({
    queryKey: ['sales', business.id, 'serial-warranties', serial, page],
    queryFn: ({ signal }) => request<{ items: Warranty[]; hasMore: boolean }>(token,
      endpoint(business.id, 'electronics/warranties', { serial, page }), { signal }),
    enabled: !!serial,
  })

  function search(event: FormEvent) {
    event.preventDefault()
    const value = input.trim()
    if (!value) return
    if (value === serial && page === 1) void records.refetch()
    else {
      setSerial(value)
      setPage(1)
    }
  }

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><ShieldCheck size={14} /> Sales <span>/</span> Transactions</p>
      <h1>Serial warranties</h1><p className="page-subtitle">Find sale receipts, coverage dates and returns for a sold serial number.</p></div></div>
    {claimRecorded && <div className="notice notice-success" role="status">Claim recorded.
      <button type="button" className="button button-sm" onClick={openClaims}>View warranty claims</button></div>}
    <article className="card">
      <form className="table-toolbar" onSubmit={search}>
        <label className="search-control"><Search size={16} /><input type="search" aria-label="Serial number" placeholder="Enter a serial number"
          autoComplete="off" maxLength={80} value={input} onChange={(event) => setInput(event.target.value)} required /></label>
        <button className="button button-primary" type="submit" disabled={!input.trim() || records.isFetching}>Look up serial</button>
      </form>
      {serial && records.isPending && <Skeleton className="table-skeleton" />}
      {records.isError && <div className="panel-notice"><ErrorNotice error={records.error} retry={() => void records.refetch()} /></div>}
      {records.data?.items.length === 0 && <Empty title="No sale found for this serial" />}
      {!!records.data?.items.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Product</th><th scope="col">Serial</th><th scope="col">Sale date</th><th scope="col">Covered through</th>
          <th scope="col">Status</th><th scope="col">Receipt</th><th scope="col">Actions</th></tr></thead>
        <tbody>{records.data.items.map((record) => <tr key={`${record.saleId}:${record.sku}:${record.serial}`}>
          <td><strong>{record.productName}</strong><small className="block">{record.sku}</small></td>
          <td>{record.serial}</td><td>{calendarDay(record.soldOn, { dateStyle: 'medium' })}</td>
          <td>{record.coveredThrough ? calendarDay(record.coveredThrough, { dateStyle: 'medium' }) : '—'}</td>
          <td><Status value={statusLabel[record.status]} /></td>
          <td><button type="button" className="text-button" onClick={() => setReceipt(record.saleId)}>{record.receiptNumber}</button></td>
          <td>{record.status === 'active' && business.permissions.includes('sales.write') &&
            <button type="button" className="button button-sm" onClick={() => { setClaimRecorded(false); setDevice(record) }}>Open claim</button>}</td>
        </tr>)}</tbody>
      </table></div>}
      {(page > 1 || records.data?.hasMore) && <div className="table-footer"><span>Page {page}</span><div>
        <button className="button button-sm" type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="button button-sm" type="button" disabled={!records.data?.hasMore} onClick={() => setPage(page + 1)}>Next</button>
      </div></div>}
    </article>
    {receipt && <SaleReceiptLookup token={token} scope={scope} saleId={receipt} onClose={() => setReceipt(undefined)} />}
    {device && <OpenWarrantyClaim token={token} scope={scope} device={device} close={() => setDevice(undefined)}
      saved={() => { setDevice(undefined); setClaimRecorded(true) }} />}
  </section>
}
