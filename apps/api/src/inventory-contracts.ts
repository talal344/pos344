import { z } from 'zod';
import { amount, id, label, limit, page, positiveQuantity } from './contracts.js';

const note = z.string().trim().max(500);
const code = z.string().trim().min(1).max(80);
const productLine = z.strictObject({ productId: id });
const traceFields = {
  batch: code.optional(),
  expiresOn: z.iso.date().refine((value) => !value.startsWith('0000'), 'Enter a valid expiry date.').optional(),
  serials: z.array(code).min(1).max(100).optional().refine((serials) =>
    !serials || new Set(serials).size === serials.length, 'Serial numbers must be distinct.'),
};
const receivedLine = productLine.extend({ ...traceFields, quantity: positiveQuantity });
const command = z.strictObject({ clientId: id });
const reason = note.min(1);
const search = z.string().trim().max(120).default('');
const version = z.number().int().min(1).max(2_147_483_646);
const distinctProducts = ({ items }: { items: Array<{ productId: string }> }) =>
  new Set(items.map(({ productId }) => productId.toLowerCase())).size === items.length;

export const supplierWrite = z.strictObject({
  name: label,
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.email().max(254).nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  taxNumber: z.string().trim().max(120).nullable().optional(),
});
export const supplierUpdate = supplierWrite.extend({ version, status: z.enum(['active', 'archived']) });
export const supplierQuery = z.strictObject({ page, limit, q: search, status: z.enum(['all', 'active', 'archived']).default('active') });

export const orderCreate = command.extend({
  supplierId: id, warehouseId: id, note: note.default(''),
  items: z.array(productLine.extend({ quantity: positiveQuantity, unitCost: amount })).min(1).max(50),
}).refine(distinctProducts, 'Include each product once per order.');

export const goodsReceive = command.extend({
  note: note.default(''), items: z.array(receivedLine).min(1).max(50),
}).refine(distinctProducts, 'Include each product once per receipt.');

const stockLine = productLine.extend({ ...traceFields, tagId: id.optional() });
const countQuantity = z.string().regex(/^\d{1,15}(\.\d{1,3})?$/, 'Enter a quantity with up to three decimal places.');
const stockFields = command.extend({ warehouseId: id, note: reason });
export const stockDocument = z.discriminatedUnion('kind', [
  stockFields.extend({ kind: z.literal('transfer'), destinationId: id, items: z.array(productLine.extend({
    quantity: positiveQuantity, tagId: id.optional(),
  })).min(1).max(50) }),
  stockFields.extend({ kind: z.literal('adjustment'), items: z.array(stockLine.extend({
    direction: z.enum(['increase', 'decrease']), quantity: positiveQuantity, unitCost: amount.optional(),
  })).min(1).max(50) }),
  stockFields.extend({ kind: z.literal('count'), items: z.array(stockLine.extend({
    countedQuantity: countQuantity, expectedQuantity: countQuantity, unitCost: amount.optional(),
  })).min(1).max(50) }),
]).refine(distinctProducts, 'Include each product once per document.')
  .refine((input) => input.kind !== 'transfer' || input.warehouseId.toLowerCase() !== input.destinationId.toLowerCase(), 'Choose a different destination warehouse.');

export const ordersQuery = z.strictObject({ page, limit, q: search });
export const stockDocumentsQuery = z.strictObject({
  page, limit, kind: z.enum(['purchase', 'transfer', 'adjustment', 'count']).optional(), warehouseId: id.optional(),
});
export const movementQuery = z.strictObject({ page, limit, warehouseId: id, productId: id.optional() });
export const valuationQuery = z.strictObject({ page, limit, warehouseId: id, q: search });
export const traceQuery = z.strictObject({
  page, limit, q: search, warehouseId: id, productId: id.optional(),
  expiry: z.enum(['all', 'expired', 'soon']).default('all'), availability: z.enum(['in_stock', 'all']).default('in_stock'),
});
export const traceHistoryQuery = z.strictObject({ page, limit });
export const warehouseCreate = z.strictObject({
  branchId: id, name: label, code: z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{0,15}$/, 'Use up to 16 uppercase letters, digits, or hyphens.'),
});
