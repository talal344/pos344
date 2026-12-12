import { z } from 'zod';

export const id = z.uuid();
export const label = z.string().trim().min(1).max(120);
const optionalBarcode = z.string().trim().min(1).max(80).nullable().optional();
export const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount with up to two decimal places.');
export const quantity = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/, 'Enter a quantity with up to three decimal places.');
export const positiveQuantity = quantity.refine((value) => Number(value) > 0, 'Quantity must be greater than zero.');
export const recipeUpdate = z.strictObject({
  version: z.number().int().min(0).max(2_147_483_646),
  ingredients: z.array(z.strictObject({ productId: id.transform((value) => value.toLowerCase()), quantity: positiveQuantity })).max(50),
}).refine(({ ingredients }) => new Set(ingredients.map(({ productId }) => productId)).size === ingredients.length,
  'Choose each ingredient once.');

const industryCode = z.string().regex(/^[a-z-]{1,24}$/);
export const industryConfiguration = z.strictObject({
  preset: industryCode,
  modules: z.array(industryCode).max(8).refine((values) => new Set(values).size === values.length),
  version: z.number().int().min(0).max(2_147_483_646),
});

const wholeUnits = z.string().regex(/^[1-9]\d{0,8}$/, 'Enter a positive whole quantity.');
export const planProduction = z.strictObject({
  clientId: id,
  warehouseId: id,
  productId: id,
  recipeVersion: z.number().int().min(1).max(2_147_483_647),
  quantity: wholeUnits,
  scheduledDate: z.iso.date().refine((value) => value >= '0001-01-01'),
});
export const completeProduction = z.strictObject({ quantity: wholeUnits });
export const reverseProductionWastage = z.strictObject({ clientId: id, reason: z.string().trim().min(1).max(500) });
export const recordProductionWastage = reverseProductionWastage.extend({ quantity: wholeUnits });

export const countryCode = z.string().regex(/^[A-Z]{2}$/);
const currencyCode = z.string().regex(/^[A-Z]{3}$/).refine((value) => {
  // POS Pro stores PKR to two places even when the runtime formats it as whole rupees.
  if (value === 'PKR') return true;
  if (!Intl.supportedValuesOf('currency').includes(value)) return false;
  return new Intl.NumberFormat('en', { style: 'currency', currency: value }).resolvedOptions().maximumFractionDigits === 2;
}, 'Select a supported currency that uses two fractional digits.');
export const timeZone = z.string().min(1).max(75).refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return /^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value);
  } catch {
    return false;
  }
}, 'Enter a valid IANA time zone.');
export const page = z.coerce.number().int().min(1).max(100_000).default(1);
export const limit = z.coerce.number().int().min(1).max(100).default(20);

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
  warrantyDays: z.number().int().min(0).max(3650).optional(),
});

export const productUpdate = z.strictObject({
  ...productCreate.omit({ cost: true, reorderLevel: true }).partial().shape,
  cost: amount.optional(),
  reorderLevel: quantity.optional(),
  version: z.number().int().positive().max(2147483646),
}).refine((input) => Object.keys(input).some((key) => key !== 'version'), 'Enter at least one product change.');

export const productExportQuery = z.strictObject({ status: z.enum(['active', 'archived', 'all']).default('active') });

export const productQuery = z.strictObject({
  page,
  limit,
  q: z.string().trim().max(120).default(''),
  warehouseId: id.optional(),
  categoryId: id.optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  stock: z.enum(['low', 'empty']).optional(),
  forCheckout: z.literal('true').optional(),
}).refine((query) => !(query.stock || query.forCheckout) || !!query.warehouseId, 'Select a warehouse for stock filters.');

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

export const salesForecastQuery = z.strictObject({
  branchId: id,
  days: z.enum(['7', '14']).default('7').transform(Number),
});

export const salesQuery = z.strictObject({ page, limit, branchId: id.optional(), customerId: id.optional() });

const taxRateBps = z.number().int().min(0).max(10_000);
export const checkoutTaxUpdate = z.strictObject({ taxRateBps, expectedTaxRateBps: taxRateBps });
const saleAmount = z.string().regex(/^\d{1,17}(\.\d{1,2})?$/, 'Enter an amount with up to two decimal places.');
const paymentReference = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/, 'Enter a valid payment reference.');
const positivePayment = saleAmount.refine((value) => /[1-9]/.test(value), 'Payment must be greater than zero.');
export const salePayment = z.discriminatedUnion('method', [
  z.strictObject({ method: z.literal('cash'), amount: positivePayment }),
  z.strictObject({ method: z.literal('on_account'), amount: positivePayment }),
  z.strictObject({ method: z.literal('card'), amount: positivePayment, reference: paymentReference }),
  z.strictObject({ method: z.literal('bank_transfer'), amount: positivePayment, reference: paymentReference }),
]);

const saleFields = z.strictObject({
  clientId: id,
  branchId: id,
  warehouseId: id,
  customerId: id.optional(),
  discount: saleAmount.optional(),
  // The promotion total previewed at checkout. The server recomputes it from
  // the active offers and conflicts with PROMOTION_CHANGED on a mismatch, so
  // a stale preview never charges a different amount than shown.
  promotionDiscount: saleAmount.optional(),
  taxRateBps: taxRateBps.optional(),
  restaurantOrder: z.strictObject({ id, version: z.number().int().positive().max(2_147_483_647) }).optional(),
  // Converting an accepted quotation: items, quoted prices, discount, and
  // customer must match the quotation exactly; the server settles it to
  // converted inside the sale transaction. Promotions do not apply.
  quotationId: id.optional(),
  offline: z.strictObject({
    leaseId: id,
    signedAt: z.iso.datetime(),
    signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/),
  }).optional(),
  items: z.array(z.strictObject({
    productId: id,
    quantity: positiveQuantity,
    unitPrice: amount,
  })).min(1).max(100),
});

export const saleCreate = z.union([
  saleFields.extend({ payment: salePayment }),
  saleFields.extend({ payments: z.array(salePayment).min(1).max(10) }),
]).refine(({ items }) => new Set(items.map((item) => item.productId.toLowerCase())).size === items.length, 'Combine duplicate product lines.')
  .refine((sale) => {
    if (!('payments' in sale)) return true;
    const keys = sale.payments.map((payment) => 'reference' in payment ? `${payment.method}:${payment.reference}` : payment.method);
    return new Set(keys).size === keys.length;
  }, 'Combine cash amounts into one payment and use a distinct reference for each payment of the same method.')
  .refine((sale) => {
    const payments = 'payments' in sale ? sale.payments : [sale.payment];
    return !payments.some(({ method }) => method === 'on_account') || (!!sale.customerId && payments.length === 1);
  }, 'Charge the entire sale to a selected customer account.')
  .refine((sale) => !sale.offline || !sale.restaurantOrder, 'Table orders require connected checkout.')
  .refine((sale) => !sale.offline || !sale.quotationId, 'Quotation conversion requires connected checkout.')
  .refine((sale) => !sale.quotationId || !sale.restaurantOrder, 'A sale cannot settle both a table order and a quotation.')
  .refine((sale) => !sale.offline || (!sale.customerId && 'payment' in sale && sale.payment.method === 'cash'),
    'Offline device checkout accepts a single walk-in cash payment.');

export const stockReceipt = z.strictObject({ clientId: id, warehouseId: id, productId: id, quantity: positiveQuantity });
