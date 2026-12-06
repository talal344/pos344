import { z } from 'zod';

export const id = z.uuid();
const label = z.string().trim().min(1).max(120);
const optionalBarcode = z.string().trim().min(1).max(80).nullable().optional();
const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount with up to two decimal places.');
const quantity = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/, 'Enter a quantity with up to three decimal places.');
const positiveQuantity = quantity.refine((value) => Number(value) > 0, 'Quantity must be greater than zero.');
const countryCode = z.string().regex(/^[A-Z]{2}$/);
const currencyCode = z.string().regex(/^[A-Z]{3}$/).refine((value) => {
  // POS Pro stores PKR to two places even when the runtime formats it as whole rupees.
  if (value === 'PKR') return true;
  if (!Intl.supportedValuesOf('currency').includes(value)) return false;
  return new Intl.NumberFormat('en', { style: 'currency', currency: value }).resolvedOptions().maximumFractionDigits === 2;
}, 'Select a supported currency that uses two fractional digits.');
const timeZone = z.string().min(1).max(75).refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return /^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value);
  } catch {
    return false;
  }
}, 'Enter a valid IANA time zone.');
const page = z.coerce.number().int().min(1).max(100_000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);

export const onboarding = z.strictObject({
  name: label,
  category: label,
  country: countryCode.default('PK'),
  currency: currencyCode.default('PKR'),
  timeZone: timeZone.default('Asia/Karachi'),
  branchName: label.default('Main Branch'),
  warehouseName: label.default('Main Warehouse'),
  address: z.string().trim().max(500).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.email().max(254).optional(),
  taxNumber: z.string().trim().max(120).optional(),
  invoicePrefix: z.string().trim().regex(/^[A-Z0-9][A-Z0-9-]{0,11}$/).default('INV'),
});

export const catalogKind = z.enum(['categories', 'brands', 'units']);
export const catalogEntry = z.strictObject({ name: label });
export const catalogUnit = catalogEntry.extend({ abbreviation: z.string().trim().min(1).max(16) });
export const catalogEntryUpdate = catalogEntry.extend({ version: z.number().int().min(1).max(2_147_483_647) });
export const catalogUnitUpdate = catalogUnit.extend({ version: catalogEntryUpdate.shape.version });

export const productCreate = z.strictObject({
  name: label,
  sku: z.string().trim().min(1).max(64),
  barcode: optionalBarcode,
  description: z.string().trim().max(2000).nullable().optional(),
  categoryId: id.nullable().optional(),
  brandId: id.nullable().optional(),
  unitId: id.nullable().optional(),
  price: amount,
  cost: amount.default('0'),
  reorderLevel: quantity.default('0'),
});

export const productUpdate = z.strictObject({
  ...productCreate.omit({ cost: true, reorderLevel: true }).partial().shape,
  cost: amount.optional(),
  reorderLevel: quantity.optional(),
  version: z.number().int().positive().max(2147483646),
}).refine((input) => Object.keys(input).some((key) => key !== 'version'), 'Enter at least one product change.');

export const productQuery = z.strictObject({
  page,
  limit,
  q: z.string().trim().max(120).default(''),
  warehouseId: id.optional(),
  categoryId: id.optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
});

export const archiveQuery = z.strictObject({ version: z.coerce.number().int().positive().max(2147483646) });

const customerDetails = z.strictObject({
  name: label,
  phone: z.string().trim().min(1).max(40).nullable(),
  email: z.string().trim().pipe(z.email().max(254)).nullable(),
  address: z.string().trim().min(1).max(500).nullable(),
  taxNumber: z.string().trim().min(1).max(120).nullable(),
  notes: z.string().trim().min(1).max(2000).nullable(),
});

export const customerWrite = customerDetails.partial({ phone: true, email: true, address: true, taxNumber: true, notes: true });
export const customerUpdate = customerDetails.extend({ version: z.number().int().positive().max(2147483646) });
export const customerQuery = z.strictObject({
  page,
  limit,
  q: z.string().trim().max(120).default(''),
  status: z.enum(['active', 'archived', 'all']).default('active'),
});

export const dashboardQuery = z.strictObject({
  branchId: id.optional(),
  days: z.enum(['7', '30', '90']).default('7').transform(Number),
});

export const salesQuery = z.strictObject({ page, limit, branchId: id.optional(), customerId: id.optional() });

export const saleCreate = z.strictObject({
  clientId: id,
  branchId: id,
  warehouseId: id,
  customerId: id.optional(),
  items: z.array(z.strictObject({
    productId: id,
    quantity: positiveQuantity,
    unitPrice: amount,
  })).min(1).max(100),
  payment: z.strictObject({ method: z.literal('cash'), amount }),
}).refine(({ items }) => new Set(items.map((item) => item.productId.toLowerCase())).size === items.length, 'Combine duplicate product lines.');

export const stockReceipt = z.strictObject({ clientId: id, warehouseId: id, productId: id, quantity: positiveQuantity });
