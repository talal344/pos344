import { Inject, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { Identity } from './auth.js';
import type { recordProductionWastage, reverseProductionWastage } from './contracts.js';
import type { goodsReceive, movementQuery, stockDocument, stockDocumentsQuery, traceHistoryQuery, traceQuery, warehouseCreate, valuationQuery } from './inventory-contracts.js';
import { ApiError, conflict, missing } from './errors.js';
import { purchaseLines } from './purchasing.js';
import { assertRestaurant } from './restaurant.js';
import { asQuantity, lockTransactionKey, payloadHash, postJournal, roundPositiveQuotient } from './stock.js';
import { allocateIntake, allocateRemoval, postAllocations } from './stock-trace.js';
import type { StockLocation } from './stock-trace.js';
import { amountFromMinor, assertLocation, audit, decimalToInteger, WorkspaceService } from './workspace.js';

type Operation = z.output<typeof stockDocument> | (z.output<typeof goodsReceive> & { kind: 'purchase'; orderId: string });
type ProductionAdjustment = { orderId: string; reverses?: { id: string; valueMinor: string; unitCostMinor: string } };
type DocumentRow = { id: string; kind: Operation['kind']; number: string; warehouseId: string; warehouseName: string;
  destinationId: string | null; destinationName: string | null; orderId: string | null; note: string; createdAt: Date;
  productionOrderId: string | null; reversesDocumentId: string | null };
type DocumentLine = { productId: string; productName: string; quantityDelta: string; valueMinor: string;
  unitCostMinor: string; countedQuantity: string | null; expectedQuantity: string | null };
const documents = `
  SELECT d.id, d.kind, d.number, d.warehouse_id AS "warehouseId", warehouse.name AS "warehouseName",
    d.destination_id AS "destinationId", destination.name AS "destinationName", d.order_id AS "orderId", d.note, d.created_at AS "createdAt",
    d.production_order_id AS "productionOrderId", d.reverses_document_id AS "reversesDocumentId"
  FROM inventory_documents d
  JOIN warehouses warehouse ON (warehouse.business_id, warehouse.id) = (d.business_id, d.warehouse_id)
  LEFT JOIN warehouses destination ON (destination.business_id, destination.id) = (d.business_id, d.destination_id)
`;

async function documentDetail(client: PoolClient, businessId: string, id: string, canCost: boolean) {
  const { rows: [document] } = await client.query<DocumentRow>(`${documents} WHERE (d.business_id, d.id) = ($1, $2)`, [businessId, id]);
  if (!document) missing('Inventory document not found.');
  const { rows: lines } = await client.query<DocumentLine>(`
    SELECT product_id AS "productId", product_name AS "productName", quantity_delta::text AS "quantityDelta",
      value_delta_minor AS "valueMinor", unit_cost_minor AS "unitCostMinor", counted_quantity::text AS "countedQuantity",
      expected_quantity::text AS "expectedQuantity"
    FROM inventory_document_lines WHERE (business_id, document_id) = ($1, $2) ORDER BY product_name, product_id
  `, [businessId, id]);
  const { rows: tracking } = await client.query<{ productId: string; code: string; kind: string; quantity: string;
    movementType: string; expiresOn: string | null; batch: string | null }>(`
    SELECT m.product_id AS "productId", t.code, t.kind, a.quantity_delta::text AS quantity, m.movement_type AS "movementType",
      t.expires_on::text AS "expiresOn", t.batch_code AS batch
    FROM inventory_movements m
    JOIN stock_tag_movements a ON (a.business_id, a.movement_id) = (m.business_id, m.id)
    JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (a.business_id, a.product_id, a.tag_id)
    WHERE (m.business_id, m.document_id) = ($1, $2) ORDER BY m.product_id, m.movement_type, t.code
  `, [businessId, id]);
  return { ...document, items: lines.map(({ valueMinor, unitCostMinor, ...line }) => ({
    ...line, value: canCost ? amountFromMinor(valueMinor) : null, unitCost: canCost ? amountFromMinor(unitCostMinor) : null,
  })), tracking };
}

async function insertMovement(client: PoolClient, location: StockLocation, documentId: string, actorId: string,
  kind: string, units: bigint, cost: bigint, value: bigint) {
  const { rows: [movement] } = await client.query<{ id: string }>(`
    INSERT INTO inventory_movements (business_id, warehouse_id, product_id, document_id, movement_type, quantity_delta,
      unit_cost_minor, value_delta_minor, created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id
  `, [location.businessId, location.warehouseId, location.productId, documentId, kind,
    asQuantity(units), cost.toString(), value.toString(), actorId]);
  if (!movement) throw new Error('Stock movement did not return an ID.');
  return movement.id;
}

async function changeStock(client: PoolClient, businessId: string, warehouseId: string, document: { id: string; number: string },
  identity: Identity, input: Operation, line: Operation['items'][number], ordered: Awaited<ReturnType<typeof purchaseLines>>, production?: ProductionAdjustment) {
  const productId = line.productId;
  await lockTransactionKey(client, businessId, 'product', productId);
  const { rows: [product] } = await client.query<{ name: string; status: string; cost: string }>(`
    SELECT name, status, cost_price_minor AS cost FROM products WHERE (business_id, id) = ($1, $2)
  `, [businessId, productId]);
  if (!product) missing('Product not found.');
  if (product.status !== 'active' && !production) conflict('PRODUCT_ARCHIVED', `${product.name} is archived.`);
  const location = { businessId, warehouseId, productId };
  const { rows: [stock] } = await client.query<{ quantity: string; value: string }>(`
    SELECT quantity::text, value_minor AS value FROM inventory_balances WHERE (business_id, warehouse_id, product_id) = ($1, $2, $3)
    FOR UPDATE
  `, [businessId, warehouseId, productId]);
  const available = decimalToInteger(stock?.quantity ?? '0', 3);
  const currentValue = BigInt(stock?.value ?? '0');
  let units: bigint;
  let expected: string | null = null;
  let counted: string | null = null;
  if ('countedQuantity' in line) {
    expected = asQuantity(decimalToInteger(line.expectedQuantity, 3));
    if (expected !== asQuantity(available)) conflict('COUNT_STALE', `Stock changed for ${product.name}. Reload the expected quantity and count again.`);
    counted = asQuantity(decimalToInteger(line.countedQuantity, 3));
    units = decimalToInteger(counted, 3) - available;
  } else {
    units = decimalToInteger(line.quantity, 3);
    if ('direction' in line && line.direction === 'decrease') units = -units;
  }
  const transferring = input.kind === 'transfer';
  const removing = transferring || units < 0n;
  const removed = units < 0n ? -units : units;
  const traceSpec = 'batch' in line || 'serials' in line || 'expiresOn' in line ? line : {};
  const hasIntakeTrace = ('batch' in traceSpec && traceSpec.batch) || ('serials' in traceSpec && traceSpec.serials) ||
    ('expiresOn' in traceSpec && traceSpec.expiresOn);
  const tagId = 'tagId' in line ? line.tagId : undefined;
  if ((removing && hasIntakeTrace) || (!removing && tagId) || (units === 0n && hasIntakeTrace) ||
      (removing && 'unitCost' in line && line.unitCost !== undefined)) {
    throw new ApiError(400, 'INVALID_STOCK_DETAILS', 'Use receipt details and cost for increases, or select an existing lot for decreases.');
  }

  let unitCost = 'unitCost' in line && line.unitCost !== undefined ? decimalToInteger(line.unitCost, 2)
    : available > 0n ? roundPositiveQuotient(currentValue * 1000n, available) : BigInt(product.cost);
  let value = 0n;
  if (production?.reverses) {
    unitCost = BigInt(production.reverses.unitCostMinor);
    value = -BigInt(production.reverses.valueMinor);
  } else if (removing) {
    if (removed > available) conflict('INSUFFICIENT_STOCK', `Insufficient stock for ${product.name}.`);
    unitCost = roundPositiveQuotient(currentValue * 1000n, available);
    const movedValue = roundPositiveQuotient(currentValue * removed, available);
    value = transferring ? movedValue : -movedValue;
  } else if (input.kind === 'purchase') {
    const orderLine = ordered.find((row) => row.productId === productId);
    if (!orderLine) conflict('PRODUCT_NOT_ORDERED', `${product.name} is not on the purchase order.`);
    if (units + decimalToInteger(orderLine.received, 3) > decimalToInteger(orderLine.quantity, 3)) {
      conflict('ORDER_QUANTITY_EXCEEDED', `The receipt exceeds the remaining quantity for ${product.name}.`);
    }
    unitCost = BigInt(orderLine.cost);
    value = roundPositiveQuotient(unitCost * units, 1000n);
  } else {
    value = roundPositiveQuotient(unitCost * units, 1000n);
  }
  await client.query(`
    INSERT INTO inventory_document_lines (business_id, document_id, product_id, product_name, quantity_delta,
      unit_cost_minor, value_delta_minor, counted_quantity, expected_quantity)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
  `, [businessId, document.id, productId, product.name, asQuantity(units), unitCost.toString(), value.toString(), counted, expected]);
  if (units === 0n) return;

  const allocations = production ? [] : removing ? await allocateRemoval(client, location, removed, available, false, tagId)
    : await allocateIntake(client, location, units, traceSpec, input.kind === 'purchase');
  if (input.kind === 'transfer') {
    const outgoing = await insertMovement(client, location, document.id, identity.id, 'transfer_out', -units, unitCost, -value);
    await postAllocations(client, location, outgoing, allocations, -1n);
    const destination = { ...location, warehouseId: input.destinationId };
    const incoming = await insertMovement(client, destination, document.id, identity.id, 'transfer_in', units, unitCost, value);
    await postAllocations(client, destination, incoming, allocations, 1n);
    return;
  }
  const movementId = await insertMovement(client, location, document.id, identity.id, input.kind, units, unitCost, value);
  await postAllocations(client, location, movementId, allocations, units > 0n ? 1n : -1n);
  if (value === 0n) return;
  await postJournal(client, { businessId, actorId: identity.id, movementId, description: `${document.number} ${product.name}` },
    value > 0n ? [
      { code: '1200', debit: value, credit: 0n },
      { code: input.kind === 'purchase' ? '2110' : production?.reverses ? '5100' : '4100', debit: 0n, credit: value },
    ] : [
      { code: '5100', debit: -value, credit: 0n }, { code: '1200', debit: 0n, credit: -value },
    ]);
}

@Injectable()
export class InventoryOperations {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  post(identity: Identity, businessId: string, input: Operation) {
    return this.workspace.inBusiness(identity, businessId, 'inventory.write', async (client, membership) => {
      if (input.kind === 'purchase' && !membership.permissions.includes('purchases.write')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow receiving purchases.');
      }
      return this.postDocument(client, identity, businessId, input, membership.permissions.includes('products.cost'));
    });
  }

  postProductionWastage(identity: Identity, businessId: string, orderId: string,
    input: z.output<typeof recordProductionWastage> | z.output<typeof reverseProductionWastage>, reversalId?: string) {
    return this.workspace.inBusiness(identity, businessId, 'inventory.write', async (client, membership) => {
      if (!membership.permissions.includes('inventory.read')) {
        throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow reading inventory.');
      }
      await assertRestaurant(client, businessId);
      const { rows: [order] } = await client.query<{ warehouseId: string; productId: string }>(`
        SELECT warehouse_id AS "warehouseId", product_id AS "productId"
        FROM restaurant_production_orders WHERE (business_id, id) = ($1,$2)
      `, [businessId, orderId]);
      if (!order) missing('Production order not found.');
      let reversal: ProductionAdjustment['reverses'];
      let units = 'quantity' in input ? input.quantity : '';
      if (reversalId) {
        const { rows: [original] } = await client.query<{ id: string; quantity: string; valueMinor: string; unitCostMinor: string }>(`
          SELECT d.id, abs(l.quantity_delta)::text AS quantity, l.value_delta_minor::text AS "valueMinor",
            l.unit_cost_minor::text AS "unitCostMinor"
          FROM inventory_documents d JOIN inventory_document_lines l ON (l.business_id, l.document_id) = (d.business_id, d.id)
          WHERE (d.business_id, d.production_order_id, d.id, l.product_id) = ($1,$2,$3,$4) AND d.reverses_document_id IS NULL
        `, [businessId, orderId, reversalId, order.productId]);
        if (!original) missing('Production wastage record not found.');
        units = original.quantity;
        reversal = original;
      }
      return this.postDocument(client, identity, businessId, {
        kind: 'adjustment', warehouseId: order.warehouseId, note: input.reason, clientId: input.clientId,
        items: [{ productId: order.productId, quantity: units, direction: reversal ? 'increase' : 'decrease' }],
      }, membership.permissions.includes('products.cost'), { orderId, reverses: reversal });
    });
  }

  private async postDocument(client: PoolClient, identity: Identity, businessId: string, input: Operation, canCost: boolean,
    production?: ProductionAdjustment) {
    const items = input.items.map((item) => ({
      ...item, productId: item.productId.toLowerCase(),
      ...('tagId' in item && item.tagId ? { tagId: item.tagId.toLowerCase() } : {}),
    })).sort((a, b) => a.productId.localeCompare(b.productId));
    const hash = payloadHash({ ...input, items, ...(production && { productionOrderId: production.orderId, reverses: production.reverses?.id }) });
    await lockTransactionKey(client, businessId, 'inventory-document', input.clientId);
    const { rows: [existing] } = await client.query<{ id: string; hash: string; actor: string }>(`
      SELECT id, payload_hash AS hash, created_by AS actor FROM inventory_documents WHERE (business_id, client_id) = ($1, $2)
    `, [businessId, input.clientId]);
    if (existing) {
      if (existing.hash !== hash || existing.actor !== identity.id) conflict('IDEMPOTENCY_CONFLICT', 'This inventory command ID belongs to another operation.');
      return documentDetail(client, businessId, existing.id, canCost);
    }
    let warehouseId: string;
    let ordered: Awaited<ReturnType<typeof purchaseLines>> = [];
    if (input.kind === 'purchase') {
      const { rows: [order] } = await client.query<{ warehouseId: string; cancelled: boolean }>(`
        SELECT warehouse_id AS "warehouseId", cancelled FROM purchase_orders WHERE (business_id, id) = ($1, $2) FOR UPDATE
      `, [businessId, input.orderId]);
      if (!order) missing('Purchase order not found.');
      if (order.cancelled) conflict('ORDER_CANCELLED', 'This order has been cancelled.');
      warehouseId = order.warehouseId;
      ordered = await purchaseLines(client, businessId, input.orderId);
    } else {
      warehouseId = input.warehouseId;
      await assertLocation(client, businessId, 'warehouses', warehouseId);
      if (input.kind === 'transfer') await assertLocation(client, businessId, 'warehouses', input.destinationId);
    }
    if (!canCost && items.some((item) => 'unitCost' in item && item.unitCost !== undefined)) {
      throw new ApiError(403, 'COST_PERMISSION_REQUIRED', 'Your role does not allow entering stock costs.');
    }
    const { rows: [document] } = await client.query<{ id: string; number: string }>(`
      INSERT INTO inventory_documents (business_id, kind, warehouse_id, destination_id, order_id, note, client_id, payload_hash, created_by,
        production_order_id, reverses_document_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, number
    `, [businessId, input.kind, warehouseId, input.kind === 'transfer' ? input.destinationId : null,
      input.kind === 'purchase' ? input.orderId : null, input.note, input.clientId, hash, identity.id, production?.orderId ?? null, production?.reverses?.id ?? null]);
    if (!document) throw new Error('Inventory document did not return an ID.');
    for (const item of items) await changeStock(client, businessId, warehouseId, document, identity, input, item, ordered, production);
    await audit(client, { businessId, actorId: identity.id, action: production?.reverses ? 'reverse' : 'post', entityType: 'inventory_document',
      entityId: document.id, details: { kind: input.kind, ...(production && { productionOrderId: production.orderId, reverses: production.reverses?.id }) } });
    return documentDetail(client, businessId, document.id, canCost);
  }

  list(identity: Identity, businessId: string, query: z.output<typeof stockDocumentsQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'inventory.read', async (client) => {
      if (query.warehouseId) await assertLocation(client, businessId, 'warehouses', query.warehouseId);
      const filter = 'd.business_id = $1 AND ($2::text IS NULL OR d.kind = $2) AND ($3::uuid IS NULL OR $3 IN (d.warehouse_id, d.destination_id))';
      const params = [businessId, query.kind ?? null, query.warehouseId ?? null];
      const { rows: [count] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM inventory_documents d WHERE ${filter}`, params);
      const { rows: items } = await client.query<DocumentRow>(`${documents} WHERE ${filter} ORDER BY d.created_at DESC, d.id DESC LIMIT $4 OFFSET $5`,
        [...params, query.limit, (query.page - 1) * query.limit]);
      return { items, total: count?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  get(identity: Identity, businessId: string, id: string) {
    return this.workspace.inBusiness(identity, businessId, 'inventory.read', (client, member) =>
      documentDetail(client, businessId, id, member.permissions.includes('products.cost')));
  }

  movements(identity: Identity, businessId: string, query: z.output<typeof movementQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'inventory.read', async (client, member) => {
      await assertLocation(client, businessId, 'warehouses', query.warehouseId);
      const { rows: [count] } = await client.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM inventory_movements m
        WHERE (m.business_id, m.warehouse_id) = ($1, $2) AND ($3::uuid IS NULL OR m.product_id = $3)
      `, [businessId, query.warehouseId, query.productId ?? null]);
      const { rows } = await client.query<{ id: string; productName: string; sku: string; quantity: string; valueMinor: string;
        movementType: string; documentId: string | null; documentNumber: string | null; saleNumber: string | null;
        productionOrderId: string | null; createdAt: Date }>(`
        SELECT m.id, p.name AS "productName", p.sku, m.quantity_delta::text AS quantity, m.value_delta_minor AS "valueMinor",
          m.movement_type AS "movementType", d.id AS "documentId", d.number AS "documentNumber", s.number AS "saleNumber",
          coalesce(batch.production_order_id, d.production_order_id) AS "productionOrderId", m.created_at AS "createdAt"
        FROM inventory_movements m JOIN products p ON (p.business_id, p.id) = (m.business_id, m.product_id)
        LEFT JOIN inventory_documents d ON (d.business_id, d.id) = (m.business_id, m.document_id)
        LEFT JOIN sale_returns ret ON (ret.business_id, ret.id) = (m.business_id, m.sale_return_id)
        LEFT JOIN restaurant_recipe_batches batch ON (batch.business_id, batch.id) = (m.business_id, m.recipe_batch_id)
        LEFT JOIN sales s ON s.business_id = m.business_id AND
          (s.id = COALESCE(m.sale_id, ret.sale_id) OR s.client_id = batch.sale_command)
        WHERE (m.business_id, m.warehouse_id) = ($1, $2) AND ($3::uuid IS NULL OR m.product_id = $3)
        ORDER BY m.created_at DESC, m.id DESC LIMIT $4 OFFSET $5
      `, [businessId, query.warehouseId, query.productId ?? null, query.limit, (query.page - 1) * query.limit]);
      return { items: rows.map(({ valueMinor, ...row }) => ({
        ...row, value: member.permissions.includes('products.cost') ? amountFromMinor(valueMinor) : null,
      })), total: count?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  trace(identity: Identity, businessId: string, query: z.output<typeof traceQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'inventory.read', async (client) => {
      await assertLocation(client, businessId, 'warehouses', query.warehouseId);
      const data = `
        FROM stock_tag_balances b JOIN stock_tags t ON (t.business_id, t.product_id, t.id) = (b.business_id, b.product_id, b.tag_id)
        JOIN products p ON (p.business_id, p.id) = (b.business_id, b.product_id)
        JOIN businesses business ON business.id = b.business_id
        CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE business.time_zone)::date AS today) local
        WHERE (b.business_id, b.warehouse_id) = ($1, $2) AND ($3::uuid IS NULL OR b.product_id = $3)
          AND ($4 = '' OR strpos(lower(t.code), lower($4)) > 0 OR strpos(lower(t.batch_code), lower($4)) > 0
            OR strpos(lower(p.name), lower($4)) > 0 OR strpos(lower(p.sku), lower($4)) > 0)
          AND ($5 = 'all' OR b.quantity > 0)
          AND ($6 = 'all' OR ($6 = 'expired' AND t.expires_on < local.today)
            OR ($6 = 'soon' AND t.expires_on BETWEEN local.today AND local.today + 30))
      `;
      const params = [businessId, query.warehouseId, query.productId ?? null, query.q, query.availability, query.expiry];
      const { rows: [count] } = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${data}`, params);
      const { rows: items } = await client.query(`
        SELECT t.id, t.code, t.kind, t.batch_code AS batch, t.expires_on::text AS "expiresOn",
          COALESCE(t.expires_on < local.today, false) AS expired,
          p.id AS "productId", p.name AS "productName", p.sku, b.quantity::text
        ${data} ORDER BY t.expires_on NULLS LAST, t.code, t.id LIMIT $7 OFFSET $8
      `, [...params, query.limit, (query.page - 1) * query.limit]);
      return { items, total: count?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  traceHistory(identity: Identity, businessId: string, tagId: string, query: z.output<typeof traceHistoryQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'inventory.read', async (client) => {
      const { rows: [tag] } = await client.query<{ id: string; kind: string; code: string; productName: string }>(`
        SELECT t.id, t.kind, t.code, p.name AS "productName" FROM stock_tags t
        JOIN products p ON (p.business_id, p.id) = (t.business_id, t.product_id)
        WHERE (t.business_id, t.id) = ($1, $2)
      `, [businessId, tagId]);
      if (!tag) missing('Batch or serial not found.');
      const { rows: [count] } = await client.query<{ total: number }>(`
        SELECT count(*)::int AS total FROM stock_tag_movements WHERE (business_id, tag_id) = ($1, $2)
      `, [businessId, tagId]);
      const { rows: items } = await client.query(`
        SELECT m.id, a.quantity_delta::text AS quantity, m.movement_type AS "movementType",
          w.name AS "warehouseName", COALESCE(d.number, s.number) AS reference, m.created_at AS "createdAt"
        FROM stock_tag_movements a
        JOIN inventory_movements m ON (m.business_id, m.id) = (a.business_id, a.movement_id)
        JOIN warehouses w ON (w.business_id, w.id) = (m.business_id, m.warehouse_id)
        LEFT JOIN inventory_documents d ON (d.business_id, d.id) = (m.business_id, m.document_id)
        LEFT JOIN sale_returns ret ON (ret.business_id, ret.id) = (m.business_id, m.sale_return_id)
        LEFT JOIN sales s ON (s.business_id, s.id) = (m.business_id, COALESCE(m.sale_id, ret.sale_id))
        WHERE (a.business_id, a.tag_id) = ($1, $2)
        ORDER BY m.created_at DESC, m.id DESC LIMIT $3 OFFSET $4
      `, [businessId, tagId, query.limit, (query.page - 1) * query.limit]);
      return { tag, items, total: count?.total ?? 0, page: query.page, limit: query.limit };
    });
  }

  valuation(identity: Identity, businessId: string, query: z.output<typeof valuationQuery>) {
    return this.workspace.inBusiness(identity, businessId, 'products.cost', async (client, membership) => {
      if (!membership.permissions.includes('inventory.read')) throw new ApiError(403, 'PERMISSION_REQUIRED', 'Your role does not allow viewing inventory valuation.');
      await assertLocation(client, businessId, 'warehouses', query.warehouseId);
      type ValuationRow = { id: string; name: string; sku: string; quantity: string; value: string; ledgerQuantity: string; ledgerValue: string };
      const { rows: [result] } = await client.query<{ items: ValuationRow[]; total: number; quantityMismatch: number; valueMismatch: number;
        warehouseValue: string; warehouseLedger: string; businessValue: string; generalLedger: string }>(`
        WITH ledger AS (
          SELECT product_id, sum(quantity_delta) AS quantity, sum(value_delta_minor) AS value
          FROM inventory_movements WHERE (business_id, warehouse_id) = ($1, $2) GROUP BY product_id
        ), balances AS (
          SELECT product_id, quantity, value_minor AS value FROM inventory_balances WHERE (business_id, warehouse_id) = ($1, $2)
        ), stock AS (
          SELECT p.id, p.name, p.sku, COALESCE(b.quantity, 0) AS quantity, COALESCE(b.value, 0) AS value,
            COALESCE(l.quantity, 0) AS ledger_quantity, COALESCE(l.value, 0) AS ledger_value
          FROM balances b FULL JOIN ledger l USING (product_id)
          JOIN products p ON p.business_id = $1 AND p.id = COALESCE(b.product_id, l.product_id)
        ), matched AS (
          SELECT * FROM stock WHERE $5 = '' OR strpos(lower(name), lower($5)) > 0 OR strpos(lower(sku), lower($5)) > 0
        )
        SELECT (SELECT count(*)::int FROM matched) AS total,
          count(*) FILTER (WHERE quantity <> ledger_quantity)::int AS "quantityMismatch",
          count(*) FILTER (WHERE value <> ledger_value)::int AS "valueMismatch",
          COALESCE(sum(value), 0)::text AS "warehouseValue",
          COALESCE(sum(ledger_value), 0)::text AS "warehouseLedger",
          (SELECT COALESCE(sum(value_minor), 0)::text FROM inventory_balances WHERE business_id = $1) AS "businessValue",
          (SELECT COALESCE(sum(l.debit_minor - l.credit_minor), 0)::text FROM journal_entry_lines l
           JOIN chart_of_accounts a ON (a.business_id, a.id) = (l.business_id, l.account_id)
           WHERE l.business_id = $1 AND a.code = '1200') AS "generalLedger",
          COALESCE((SELECT jsonb_agg(jsonb_build_object('id', items.id, 'name', items.name, 'sku', items.sku,
             'quantity', items.quantity::text, 'value', items.value::text, 'ledgerQuantity', items.ledger_quantity::text,
             'ledgerValue', items.ledger_value::text) ORDER BY items.name, items.id)
             FROM (SELECT * FROM matched ORDER BY name, id LIMIT $3 OFFSET $4) items), '[]'::jsonb) AS items
        FROM stock
      `, [businessId, query.warehouseId, query.limit, (query.page - 1) * query.limit, query.q]);
      if (!result) throw new Error('Inventory valuation returned no result.');
      return {
        ...result, page: query.page, limit: query.limit,
        items: result.items.map((row) => ({
          ...row, value: amountFromMinor(row.value), ledgerValue: amountFromMinor(row.ledgerValue),
          averageCost: amountFromMinor(BigInt(row.value) === 0n ? 0n :
            roundPositiveQuotient(BigInt(row.value) * 1000n, decimalToInteger(row.quantity, 3))),
        })),
        warehouseValue: amountFromMinor(result.warehouseValue), warehouseLedger: amountFromMinor(result.warehouseLedger),
        businessValue: amountFromMinor(result.businessValue), generalLedger: amountFromMinor(result.generalLedger),
        reconciled: result.quantityMismatch === 0 && result.valueMismatch === 0 && result.businessValue === result.generalLedger,
      };
    });
  }

  createWarehouse(identity: Identity, businessId: string, input: z.output<typeof warehouseCreate>) {
    return this.workspace.inBusiness(identity, businessId, 'settings.manage', async (client) => {
      await assertLocation(client, businessId, 'branches', input.branchId);
      const { rows: [warehouse] } = await client.query<{ id: string; name: string; code: string }>(`
        INSERT INTO warehouses (business_id, branch_id, name, code) VALUES ($1,$2,$3,$4) RETURNING id, name, code
      `, [businessId, input.branchId, input.name, input.code]);
      if (!warehouse) throw new Error('Warehouse creation did not return an ID.');
      await audit(client, { businessId, actorId: identity.id, action: 'create', entityType: 'warehouse', entityId: warehouse.id });
      return warehouse;
    });
  }
}
