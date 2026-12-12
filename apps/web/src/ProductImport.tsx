import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Download, Package, Upload } from 'lucide-react'
import { endpoint, request, type WorkspaceScope } from './api'
import { downloadCsv, parseCsv } from './csv'
import { ErrorNotice, Status } from './ui'

const templateHeaders = ['Name', 'SKU', 'Barcode', 'Retail price', 'Cost', 'Opening stock', 'Category', 'Brand', 'Unit', 'Status']
const rowKeys = ['name', 'sku', 'barcode', 'retailPrice', 'cost', 'openingStock', 'category', 'brand', 'unit', 'status'] as const
type ImportRow = Record<(typeof rowKeys)[number], string>
type RowResult = { line: number; sku: string; name: string; status: 'ready' | 'skip' | 'error'; errors: string[] }
type Summary = { total: number; ready: number; skipped: number; errors: number; imported?: number; stockReceipts?: number }
type ImportResponse = { summary: Summary; rows: RowResult[] }

function rowsFromCsv(text: string): { rows: ImportRow[] } | { error: string } {
  const table = parseCsv(text)
  const [header, ...body] = table
  if (!header || body.length === 0) return { error: 'The file needs the template header row and at least one product row.' }
  const normalized = header.map((cell) => cell.trim().toLowerCase())
  const columns = templateHeaders.map((name) => {
    const wanted = name.toLowerCase()
    return normalized.findIndex((cell) => cell === wanted || cell.startsWith(`${wanted} (`))
  })
  const missing = templateHeaders.filter((_, index) => columns[index] === -1)
  if (missing.length > 0) return { error: `Missing column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Download the template and keep its headers.` }
  if (body.length > 1000) return { error: 'Import up to 1,000 products per file. Split larger catalogs into multiple files.' }
  return {
    rows: body.map((cells) => Object.fromEntries(
      rowKeys.map((key, index) => [key, cells[columns[index]!] ?? '']),
    ) as ImportRow),
  }
}

export default function ProductImport({ token, scope }: { token: string; scope: WorkspaceScope }) {
  const { business, warehouse } = scope
  const queryClient = useQueryClient()
  const fileInput = useRef<HTMLInputElement>(null)
  const [fileName, setFileName] = useState('')
  const [rows, setRows] = useState<ImportRow[]>([])
  const [fileError, setFileError] = useState('')
  const [clientId, setClientId] = useState('')

  const preview = useMutation({
    mutationFn: (input: ImportRow[]) => request<ImportResponse>(token, endpoint(business.id, 'products/import/preview'), {
      method: 'POST', body: JSON.stringify({ warehouseId: warehouse.id, rows: input }),
    }),
  })
  const confirm = useMutation({
    mutationFn: () => request<ImportResponse>(token, endpoint(business.id, 'products/import'), {
      method: 'POST', body: JSON.stringify({ clientId, warehouseId: warehouse.id, rows }),
    }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['products', business.id] })
      void queryClient.invalidateQueries({ queryKey: ['catalog', business.id] })
      void queryClient.invalidateQueries({ queryKey: ['dashboard', business.id] })
    },
  })

  async function chooseFile(file: File | undefined) {
    if (!file) return
    setFileName(file.name)
    setFileError('')
    preview.reset()
    confirm.reset()
    const parsed = rowsFromCsv(await file.text())
    if ('error' in parsed) {
      setRows([])
      setFileError(parsed.error)
      return
    }
    setRows(parsed.rows)
    setClientId(crypto.randomUUID())
    preview.mutate(parsed.rows)
  }

  const report = confirm.data ?? preview.data
  const readyCount = preview.data?.summary.ready ?? 0

  return <section className="page">
    <div className="page-heading"><div><p className="breadcrumb"><Package size={14} /> Products</p><h1>Bulk import</h1>
      <p className="page-subtitle">Import products from a CSV file into {warehouse.name}. Opening stock is received into this warehouse. Nothing is saved until you confirm.</p></div></div>
    <article className="card appearance-card">
      <div className="flex flex-wrap items-end gap-3">
        <button type="button" className="button" onClick={() => downloadCsv('product-import-template.csv', [templateHeaders])}>
          <Download size={16} />Download template
        </button>
        <button type="button" className="button button-primary" disabled={preview.isPending || confirm.isPending}
          onClick={() => fileInput.current?.click()}>
          <Upload size={16} />{preview.isPending ? 'Checking…' : 'Choose CSV file'}
        </button>
        <input ref={fileInput} type="file" accept=".csv,text/csv" hidden
          onChange={(event) => { void chooseFile(event.target.files?.[0]); event.target.value = '' }} />
        {fileName && <span>{fileName}</span>}
      </div>
      <p>Columns: {templateHeaders.join(', ')}. Prices are in {business.currency} (for example 500 or 500.50).
        Category, brand and unit are names and are created if new. Products whose SKU already exists are skipped, never overwritten.</p>
      {fileError && <p role="alert" className="field-error">{fileError}</p>}
      {preview.isError && <ErrorNotice error={preview.error} />}
      {confirm.isError && <ErrorNotice error={confirm.error} />}
      {report && <>
        <p role="status">
          {confirm.isSuccess
            ? `Imported ${confirm.data.summary.imported ?? 0} products with ${confirm.data.summary.stockReceipts ?? 0} opening-stock receipts; ${report.summary.skipped} skipped, ${report.summary.errors} with errors.`
            : `${report.summary.ready} ready to import, ${report.summary.skipped} to skip, ${report.summary.errors} with errors, of ${report.summary.total} rows.`}
        </p>
        <div className="table-scroll"><table className="data-table">
          <thead><tr><th>Line</th><th>SKU</th><th>Name</th><th>Status</th><th>Details</th></tr></thead>
          <tbody>{report.rows.map((row) => <tr key={row.line}>
            <td>{row.line}</td><td>{row.sku || '—'}</td><td>{row.name || '—'}</td>
            <td><Status value={confirm.isSuccess && row.status === 'ready' ? 'imported' : row.status} /></td>
            <td>{row.errors.join(' ')}</td>
          </tr>)}</tbody>
        </table></div>
        {!confirm.isSuccess && <div className="flex flex-wrap items-end gap-3">
          <button type="button" className="button button-primary" disabled={readyCount === 0 || confirm.isPending}
            onClick={() => confirm.mutate()}>
            {confirm.isPending ? 'Importing…' : `Import ${readyCount} product${readyCount === 1 ? '' : 's'}`}
          </button>
          {report.summary.errors > 0 && <span>Rows with errors are not imported. Fix them in the file and choose it again to include them.</span>}
        </div>}
      </>}
    </article>
  </section>
}
