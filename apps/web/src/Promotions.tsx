import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BadgePercent, Download, Plus } from 'lucide-react'
import { businessDate, endpoint, localDay, money, quantity, request } from './api'
import type { Catalog, Page, Product, WorkspaceScope } from './api'
import { downloadCsv } from './csv'
import { ReportFilters, type ReportRange } from './ReportFilters'
import { Empty, ErrorNotice, Field, Modal, Skeleton, Status } from './ui'
import type { PromotionKind, PromotionScope } from './promotions'

// Promotions (Retail v1 Tier 2): standing offers applied automatically at
// checkout and Quick Sale. This screen manages them (promotions.manage);
// cashiers never pick or edit an offer at the till.

type Promotion = {
  id: string; name: string; kind: PromotionKind; scope: PromotionScope
  categoryId: string | null; categoryName: string | null
  productId: string | null; productName: string | null
  percentBps: number | null; amount: string | null
  buyQuantity: number | null; getQuantity: number | null
  minSubtotal: string; startsAt: string | null; endsAt: string | null
  isActive: boolean; createdAt: string; updatedAt: string
}

type Draft = {
  name: string; kind: PromotionKind; scope: PromotionScope
  categoryId: string; productId: string; percent: string; amount: string
  buyQuantity: string; getQuantity: string; minSubtotal: string
  startsAt: string; endsAt: string; isActive: boolean
}

const emptyDraft: Draft = {
  name: '', kind: 'percent', scope: 'all', categoryId: '', productId: '',
  percent: '10', amount: '', buyQuantity: '2', getQuantity: '1',
  minSubtotal: '', startsAt: '', endsAt: '', isActive: true,
}

function draftOf(promotion: Promotion): Draft {
  return {
    name: promotion.name, kind: promotion.kind, scope: promotion.scope,
    categoryId: promotion.categoryId ?? '', productId: promotion.productId ?? '',
    percent: promotion.percentBps === null ? '' : String(promotion.percentBps / 100),
    amount: promotion.amount ?? '',
    buyQuantity: promotion.buyQuantity === null ? '' : String(promotion.buyQuantity),
    getQuantity: promotion.getQuantity === null ? '' : String(promotion.getQuantity),
    minSubtotal: promotion.minSubtotal === '0.00' ? '' : promotion.minSubtotal,
    startsAt: promotion.startsAt ? promotion.startsAt.slice(0, 16) : '',
    endsAt: promotion.endsAt ? promotion.endsAt.slice(0, 16) : '',
    isActive: promotion.isActive,
  }
}

function describe(promotion: Promotion, currency: string): string {
  const offer = promotion.kind === 'percent'
    ? `${(promotion.percentBps ?? 0) / 100}% off`
    : promotion.kind === 'fixed'
      ? `${money(promotion.amount ?? '0', currency)} off`
      : `Buy ${promotion.buyQuantity} get ${promotion.getQuantity} free`
  const scope = promotion.scope === 'all' ? 'everything'
    : promotion.scope === 'category' ? promotion.categoryName ?? 'category'
      : promotion.productName ?? 'product'
  const minimum = promotion.minSubtotal !== '0.00'
    ? ` · basket ${money(promotion.minSubtotal, currency)}+` : ''
  return `${offer} · ${scope}${minimum}`
}

function windowLabel(promotion: Promotion, timeZone: string): string {
  if (!promotion.startsAt && !promotion.endsAt) return 'Always'
  const from = promotion.startsAt ? businessDate(promotion.startsAt, timeZone) : 'Now'
  const until = promotion.endsAt ? businessDate(promotion.endsAt, timeZone) : 'No end'
  return `${from} → ${until}`
}

export function Promotions({ token, scope, online, onDirty }: {
  token: string; scope: WorkspaceScope; online: boolean; onDirty: (dirty: boolean) => void
}) {
  const { business } = scope
  const client = useQueryClient()
  const [editing, setEditing] = useState<Promotion | 'new' | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [notice, setNotice] = useState('')
  const promotions = useQuery({
    queryKey: ['promotions', business.id],
    queryFn: ({ signal }) => request<{ items: Promotion[] }>(token, endpoint(business.id, 'promotions'), { signal }),
    enabled: online,
  })
  const catalog = useQuery({
    queryKey: ['catalog', business.id],
    queryFn: ({ signal }) => request<Catalog>(token, endpoint(business.id, 'catalog'), { signal }),
    enabled: online && editing !== null,
  })
  const products = useQuery({
    queryKey: ['promotion-products', business.id],
    queryFn: ({ signal }) => request<Page<Product>>(token,
      endpoint(business.id, 'products', { status: 'active', limit: 100 }), { signal }),
    enabled: online && editing !== null,
  })

  function open(target: Promotion | 'new') {
    setEditing(target)
    setDraft(target === 'new' ? emptyDraft : draftOf(target))
    setError(null)
    onDirty(true)
  }

  function close() {
    if (busy) return
    setEditing(null)
    onDirty(false)
  }

  const percentBps = Math.round(Number(draft.percent) * 100)
  const valid = draft.name.trim().length > 0
    && (draft.scope !== 'category' || draft.categoryId !== '')
    && (draft.scope !== 'product' || draft.productId !== '')
    && (draft.kind !== 'percent' || (percentBps >= 1 && percentBps <= 10_000))
    && (draft.kind !== 'fixed' || Number(draft.amount) > 0)
    && (draft.kind !== 'buy_x_get_y' || (Number(draft.buyQuantity) >= 1 && Number(draft.getQuantity) >= 1))

  async function save() {
    if (!valid || busy || editing === null) return
    setBusy(true)
    setError(null)
    const body = {
      name: draft.name.trim(), kind: draft.kind, scope: draft.scope,
      ...(draft.scope === 'category' ? { categoryId: draft.categoryId } : {}),
      ...(draft.scope === 'product' ? { productId: draft.productId } : {}),
      ...(draft.kind === 'percent' ? { percentBps } : {}),
      ...(draft.kind === 'fixed' ? { amount: draft.amount } : {}),
      ...(draft.kind === 'buy_x_get_y'
        ? { buyQuantity: Number(draft.buyQuantity), getQuantity: Number(draft.getQuantity) } : {}),
      minSubtotal: draft.minSubtotal || '0',
      ...(draft.startsAt ? { startsAt: new Date(draft.startsAt).toISOString() } : {}),
      ...(draft.endsAt ? { endsAt: new Date(draft.endsAt).toISOString() } : {}),
      isActive: draft.isActive,
    }
    try {
      await request(token, endpoint(business.id,
        editing === 'new' ? 'promotions' : `promotions/${editing.id}`),
      { method: editing === 'new' ? 'POST' : 'PUT', body: JSON.stringify(body) })
      void client.invalidateQueries({ queryKey: ['promotions', business.id] })
      void client.invalidateQueries({ queryKey: ['active-promotions', business.id] })
      setNotice(editing === 'new' ? 'Promotion created. It applies automatically at checkout.'
        : 'Promotion saved.')
      setEditing(null)
      onDirty(false)
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  async function remove(promotion: Promotion) {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await request<{ deleted: boolean; deactivated: boolean }>(
        token, endpoint(business.id, `promotions/${promotion.id}`), { method: 'DELETE' })
      void client.invalidateQueries({ queryKey: ['promotions', business.id] })
      void client.invalidateQueries({ queryKey: ['active-promotions', business.id] })
      setNotice(result.deleted ? 'Promotion deleted.'
        : 'This promotion already applied to sales, so it was deactivated instead of deleted.')
    } catch (caught) {
      setError(caught)
    } finally {
      setBusy(false)
    }
  }

  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><BadgePercent size={14} /> Sales <span>/</span> Promotions</p>
      <h1>Promotions</h1>
      <p className="page-subtitle">Offers apply automatically at checkout and Quick Sale. Cashiers cannot change the amount.</p>
    </div>
    <button className="button button-primary" type="button" disabled={!online || busy} onClick={() => open('new')}>
      <Plus size={16} /> New promotion</button></div>
    {notice && <div className="notice notice-success" role="status">{notice}</div>}
    {error && editing === null ? <div className="panel-notice"><ErrorNotice error={error} /></div> : null}
    {!online && <p className="panel-notice text-sm">Reconnect to manage promotions.</p>}
    <article className="card">
      {online && promotions.isPending && <Skeleton className="table-skeleton" />}
      {promotions.isError && <div className="panel-notice"><ErrorNotice error={promotions.error} retry={() => void promotions.refetch()} /></div>}
      {promotions.data && promotions.data.items.length === 0 &&
        <Empty title="No promotions yet" description="Create a percentage, fixed-amount, or buy-X-get-Y offer and it will apply at the till automatically." />}
      {!!promotions.data?.items.length && <div className="table-scroll"><table className="data-table">
        <thead><tr><th>Name</th><th>Offer</th><th>Validity</th><th>Status</th><th className="numeric">Action</th></tr></thead>
        <tbody>{promotions.data.items.map((promotion) => <tr key={promotion.id}>
          <td className="table-primary">{promotion.name}</td>
          <td>{describe(promotion, business.currency)}</td>
          <td>{windowLabel(promotion, business.timeZone)}</td>
          <td><Status value={promotion.isActive ? 'active' : 'inactive'} /></td>
          <td className="numeric">
            <button className="button button-sm" type="button" disabled={busy} onClick={() => open(promotion)}>Edit</button>{' '}
            <button className="button button-sm" type="button" disabled={busy} onClick={() => void remove(promotion)}>Delete</button>
          </td>
        </tr>)}</tbody></table></div>}
    </article>
    {editing !== null && <Modal title={editing === 'new' ? 'New promotion' : 'Edit promotion'}
      description="The offer applies automatically whenever a cart qualifies." onClose={close}>
      <form onSubmit={(event) => { event.preventDefault(); void save() }}>
        <div className="panel-notice">
          {error ? <ErrorNotice error={error} /> : null}
          <Field label="Name" wide><input required maxLength={120} autoFocus value={draft.name}
            placeholder="Eid sale" onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></Field>
          <Field label="Offer type"><select value={draft.kind} onChange={(event) => {
            const kind = event.target.value as PromotionKind
            setDraft({ ...draft, kind, scope: kind === 'buy_x_get_y' ? 'product' : draft.scope })
          }}>
            <option value="percent">Percentage off</option>
            <option value="fixed">Fixed amount off</option>
            <option value="buy_x_get_y">Buy X get Y free</option>
          </select></Field>
          <Field label="Applies to"><select value={draft.scope} disabled={draft.kind === 'buy_x_get_y'}
            onChange={(event) => setDraft({ ...draft, scope: event.target.value as PromotionScope })}>
            <option value="all">All products</option>
            <option value="category">One category</option>
            <option value="product">One product</option>
          </select></Field>
          {draft.scope === 'category' && <Field label="Category"><select required value={draft.categoryId}
            onChange={(event) => setDraft({ ...draft, categoryId: event.target.value })}>
            <option value="">Choose a category</option>
            {catalog.data?.categories.map((category) =>
              <option key={category.id} value={category.id}>{category.name}</option>)}
          </select></Field>}
          {draft.scope === 'product' && <Field label="Product"><select required value={draft.productId}
            onChange={(event) => setDraft({ ...draft, productId: event.target.value })}>
            <option value="">Choose a product</option>
            {products.data?.items.map((product) =>
              <option key={product.id} value={product.id}>{product.name} · {product.sku}</option>)}
          </select></Field>}
          {draft.kind === 'percent' && <Field label="Percent off"><input required inputMode="decimal"
            value={draft.percent} onChange={(event) => setDraft({ ...draft, percent: event.target.value })} /></Field>}
          {draft.kind === 'fixed' && <Field label={`Amount off (${business.currency})`}>
            <input required inputMode="decimal" placeholder="100.00" value={draft.amount}
              onChange={(event) => setDraft({ ...draft, amount: event.target.value })} /></Field>}
          {draft.kind === 'buy_x_get_y' && <>
            <Field label="Customer buys"><input required inputMode="numeric" value={draft.buyQuantity}
              onChange={(event) => setDraft({ ...draft, buyQuantity: event.target.value })} /></Field>
            <Field label="Free"><input required inputMode="numeric" value={draft.getQuantity}
              onChange={(event) => setDraft({ ...draft, getQuantity: event.target.value })} /></Field>
          </>}
          <Field label={`Minimum basket (${business.currency}, optional)`}>
            <input inputMode="decimal" placeholder="0.00" value={draft.minSubtotal}
              onChange={(event) => setDraft({ ...draft, minSubtotal: event.target.value })} /></Field>
          <Field label="Starts (optional)"><input type="datetime-local" value={draft.startsAt}
            onChange={(event) => setDraft({ ...draft, startsAt: event.target.value })} /></Field>
          <Field label="Ends (optional)"><input type="datetime-local" value={draft.endsAt}
            onChange={(event) => setDraft({ ...draft, endsAt: event.target.value })} /></Field>
          <label className="menu-setting"><input type="checkbox" checked={draft.isActive}
            onChange={(event) => setDraft({ ...draft, isActive: event.target.checked })} /> Active</label>
        </div>
        <div className="modal-actions">
          <button className="button" type="button" disabled={busy} onClick={close}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={busy || !valid}>
            {busy ? 'Saving…' : 'Save promotion'}</button>
        </div>
      </form>
    </Modal>}
  </section>
}

type DiscountReportData = ReportRange & {
  items: Array<{ promotionId: string; name: string; saleCount: number; discount: string }>
  totals: { saleCount: number; manualDiscount: string; promotionDiscount: string;
    returnDiscount: string; netDiscount: string }
}

export function DiscountReport({ token, scope, online }: {
  token: string; scope: WorkspaceScope; online: boolean
}) {
  const { business, branch } = scope
  const today = localDay(business.timeZone)
  const [filters, setFilters] = useState<ReportRange>({ from: `${today.slice(0, 7)}-01`, through: today, branchId: branch.id })
  const [applied, setApplied] = useState(filters)
  const report = useQuery({
    queryKey: ['reports', business.id, 'discounts', applied],
    queryFn: ({ signal }) => request<DiscountReportData>(token, endpoint(business.id, 'reports/discounts', applied), { signal }),
    enabled: online,
  })
  const totals = report.data?.totals
  return <section className="page">
    <div className="page-heading"><div>
      <p className="breadcrumb"><BadgePercent size={14} /> Reports <span>/</span> Sales reports</p>
      <h1>Discount reports</h1>
      <p className="page-subtitle">Manual and promotion discounts · Returns net against the combined discount</p>
    </div>
    {!!report.data?.items.length && <button className="button" type="button" onClick={() => downloadCsv(
      `discount-report-${applied.from}-${applied.through}.csv`,
      [['Promotion', 'Sales', 'Discount'],
        ...report.data.items.map((item) => [item.name, String(item.saleCount), item.discount])],
    )}><Download size={16} /> Export CSV</button>}</div>
    <article className="card">
      <ReportFilters branches={business.branches} range={filters} onChange={setFilters}
        onRun={() => setApplied(filters)} disabled={!online || report.isFetching} />
      {!online && <p className="panel-notice text-sm">Reconnect to run this report.</p>}
      {online && report.isPending && <Skeleton className="table-skeleton" />}
      {report.isError && <div className="panel-notice"><ErrorNotice error={report.error} retry={() => void report.refetch()} /></div>}
      {report.data && totals && <>
        <div className="checkout-summary panel-notice">
          <div><span>Sales with a discount</span><b>{quantity(totals.saleCount)}</b></div>
          <div><span>Manual discounts</span><b>{money(totals.manualDiscount, business.currency)}</b></div>
          <div><span>Promotion discounts</span><b>{money(totals.promotionDiscount, business.currency)}</b></div>
          <div><span>Discounts reversed by returns</span><b>{money(totals.returnDiscount, business.currency)}</b></div>
          <div><span>Net discount</span><strong>{money(totals.netDiscount, business.currency)}</strong></div>
        </div>
        {report.data.items.length === 0
          ? <Empty title="No promotion discounts in this period" description="Promotion rows appear once an offer applies to a sale." />
          : <div className="table-scroll"><table className="data-table">
            <thead><tr><th>Promotion</th><th className="numeric">Sales</th><th className="numeric">Discount</th></tr></thead>
            <tbody>{report.data.items.map((item) => <tr key={item.promotionId}>
              <td className="table-primary">{item.name}</td>
              <td className="numeric">{quantity(item.saleCount)}</td>
              <td className="numeric">{money(item.discount, business.currency)}</td>
            </tr>)}</tbody></table></div>}
      </>}
    </article>
  </section>
}
