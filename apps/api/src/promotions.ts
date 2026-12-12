import { Body, Controller, Delete, Get, Inject, Injectable, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthGuard, CurrentIdentity, type Identity } from './auth.js';
import { amount, id } from './contracts.js';
import { describeBody } from './controllers.js';
import { missing, parse } from './errors.js';
import { amountFromMinor, audit, decimalToInteger, lockCheckoutPricing, WorkspaceService } from './workspace.js';

// Promotions (Retail v1 Tier 2). Standing offers applied automatically at
// checkout: percentage off, fixed amount off, or buy-X-get-Y-free, scoped to
// all products, one category, or one product, with an optional validity
// window and minimum basket. The server calculation here is authoritative;
// the web preview (apps/web/src/promotions.ts) mirrors it exactly in minor
// units, and the sale command carries the previewed total so a stale preview
// conflicts (PROMOTION_CHANGED) instead of charging a different amount,
// exactly like the tax rate. Managing offers requires promotions.manage;
// applying them needs no permission beyond sales.write because the cashier
// cannot influence the amount.

export type PromotionKind = 'percent' | 'fixed' | 'buy_x_get_y';
export type PromotionScope = 'all' | 'category' | 'product';

export type PromotionRule = {
  id: string;
  name: string;
  kind: PromotionKind;
  scope: PromotionScope;
  categoryId: string | null;
  productId: string | null;
  percentBps: number | null;
  amountMinor: bigint | null;
  buyQuantity: number | null;
  getQuantity: number | null;
  minSubtotalMinor: bigint;
  startsAt: Date | null;
  endsAt: Date | null;
  isActive: boolean;
  createdAt: Date;
};

export type PromotionLine = {
  productId: string;
  categoryId: string | null;
  quantityMilli: bigint;
  unitPriceMinor: bigint;
  totalMinor: bigint;
};

export type AppliedPromotion = { promotionId: string; name: string; discountMinor: bigint };

function scopeLines(rule: PromotionRule, lines: PromotionLine[]): PromotionLine[] {
  if (rule.scope === 'all') return lines;
  if (rule.scope === 'category') return lines.filter((line) => line.categoryId === rule.categoryId);
  return lines.filter((line) => line.productId === rule.productId);
}

function rawDiscount(rule: PromotionRule, lines: PromotionLine[]): bigint {
  const scoped = scopeLines(rule, lines);
  const scopedTotal = scoped.reduce((sum, line) => sum + line.totalMinor, 0n);
  if (scopedTotal <= 0n) return 0n;
  if (rule.kind === 'percent') {
    // Half-up to minor units, matching line and tax rounding.
    return (scopedTotal * BigInt(rule.percentBps ?? 0) + 5000n) / 10_000n;
  }
  if (rule.kind === 'fixed') {
    const amount = rule.amountMinor ?? 0n;
    return amount < scopedTotal ? amount : scopedTotal;
  }
  // Buy X get Y free on the scoped product: each complete group of X+Y
  // whole units makes Y of them free at the current unit price.
  const [line] = scoped;
  if (!line || !rule.buyQuantity || !rule.getQuantity) return 0n;
  const wholeUnits = line.quantityMilli / 1000n;
  const groups = wholeUnits / BigInt(rule.buyQuantity + rule.getQuantity);
  const free = groups * BigInt(rule.getQuantity) * line.unitPriceMinor;
  return free < line.totalMinor ? free : line.totalMinor;
}

/**
 * Price every eligible promotion against a cart. Eligible means active,
 * inside its validity window at `now`, and the pre-discount subtotal meets
 * its minimum basket. Promotions stack: each is computed on the original
 * scoped totals, applied oldest first, and trimmed so the sale revenue
 * (subtotal − manual discount − promotions) stays at least one minor unit,
 * matching the manual-discount rule that revenue must stay positive.
 */
export function pricePromotions(
  lines: PromotionLine[],
  rules: PromotionRule[],
  options: { manualDiscountMinor: bigint; now: Date },
): { applied: AppliedPromotion[]; totalMinor: bigint } {
  const subtotal = lines.reduce((sum, line) => sum + line.totalMinor, 0n);
  let headroom = subtotal - options.manualDiscountMinor - 1n;
  if (headroom <= 0n) return { applied: [], totalMinor: 0n };
  const eligible = rules
    .filter((rule) => rule.isActive
      && (rule.startsAt === null || rule.startsAt <= options.now)
      && (rule.endsAt === null || options.now < rule.endsAt)
      && subtotal >= rule.minSubtotalMinor)
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime()
      || left.id.localeCompare(right.id));
  const applied: AppliedPromotion[] = [];
  let totalMinor = 0n;
  for (const rule of eligible) {
    if (headroom <= 0n) break;
    const raw = rawDiscount(rule, lines);
    const discountMinor = raw < headroom ? raw : headroom;
    if (discountMinor <= 0n) continue;
    applied.push({ promotionId: rule.id, name: rule.name, discountMinor });
    totalMinor += discountMinor;
    headroom -= discountMinor;
  }
  return { applied, totalMinor };
}

const promotionFields = {
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['percent', 'fixed', 'buy_x_get_y']),
  scope: z.enum(['all', 'category', 'product']),
  categoryId: id.optional(),
  productId: id.optional(),
  percentBps: z.number().int().min(1).max(10_000).optional(),
  amount: amount.optional(),
  buyQuantity: z.number().int().min(1).max(1000).optional(),
  getQuantity: z.number().int().min(1).max(1000).optional(),
  minSubtotal: amount.default('0'),
  startsAt: z.iso.datetime().optional(),
  endsAt: z.iso.datetime().optional(),
  isActive: z.boolean().default(true),
};

function checkPromotion(input: z.output<z.ZodObject<typeof promotionFields>>, ctx: z.RefinementCtx) {
  const fail = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (input.scope === 'category' && !input.categoryId) fail('categoryId', 'Choose a category.');
  if (input.scope !== 'category' && input.categoryId) fail('categoryId', 'A category only applies to category promotions.');
  if (input.scope === 'product' && !input.productId) fail('productId', 'Choose a product.');
  if (input.scope !== 'product' && input.productId) fail('productId', 'A product only applies to product promotions.');
  if (input.kind === 'percent' && input.percentBps === undefined) fail('percentBps', 'Enter a percentage.');
  if (input.kind !== 'percent' && input.percentBps !== undefined) fail('percentBps', 'A percentage only applies to percentage promotions.');
  if (input.kind === 'fixed' && (input.amount === undefined || decimalToInteger(input.amount, 2) <= 0n)) {
    fail('amount', 'Enter an amount greater than zero.');
  }
  if (input.kind !== 'fixed' && input.amount !== undefined) fail('amount', 'An amount only applies to fixed-amount promotions.');
  if (input.kind === 'buy_x_get_y') {
    if (input.scope !== 'product') fail('scope', 'Buy-X-get-Y promotions apply to one product.');
    if (input.buyQuantity === undefined) fail('buyQuantity', 'Enter how many the customer buys.');
    if (input.getQuantity === undefined) fail('getQuantity', 'Enter how many are free.');
  } else {
    if (input.buyQuantity !== undefined) fail('buyQuantity', 'Buy quantity only applies to buy-X-get-Y promotions.');
    if (input.getQuantity !== undefined) fail('getQuantity', 'Free quantity only applies to buy-X-get-Y promotions.');
  }
  if (input.startsAt && input.endsAt && input.endsAt <= input.startsAt) {
    fail('endsAt', 'The end must be after the start.');
  }
}

export const promotionCreate = z.strictObject(promotionFields).superRefine(checkPromotion);
export const promotionUpdate = z.strictObject(promotionFields).superRefine(checkPromotion);

type PromotionRow = {
  id: string; name: string; kind: PromotionKind; scope: PromotionScope;
  categoryId: string | null; categoryName: string | null;
  productId: string | null; productName: string | null;
  percentBps: number | null; amountMinor: string | null;
  buyQuantity: number | null; getQuantity: number | null;
  minSubtotalMinor: string; startsAt: Date | null; endsAt: Date | null;
  isActive: boolean; createdAt: Date; updatedAt: Date;
};

const promotionColumns = `p.id, p.name, p.kind, p.scope, p.category_id AS "categoryId",
  c.name AS "categoryName", p.product_id AS "productId", pr.name AS "productName",
  p.percent_bps AS "percentBps", p.amount_minor AS "amountMinor",
  p.buy_quantity AS "buyQuantity", p.get_quantity AS "getQuantity",
  p.min_subtotal_minor AS "minSubtotalMinor", p.starts_at AS "startsAt",
  p.ends_at AS "endsAt", p.is_active AS "isActive",
  p.created_at AS "createdAt", p.updated_at AS "updatedAt"`;
const promotionJoins = `FROM promotions p
  LEFT JOIN categories c ON (c.business_id, c.id) = (p.business_id, p.category_id)
  LEFT JOIN products pr ON (pr.business_id, pr.id) = (p.business_id, p.product_id)`;

function asPromotion(row: PromotionRow) {
  const { amountMinor, minSubtotalMinor, ...rest } = row;
  return {
    ...rest,
    amount: amountMinor === null ? null : amountFromMinor(amountMinor),
    minSubtotal: amountFromMinor(minSubtotalMinor),
  };
}

export function toRule(row: PromotionRow): PromotionRule {
  return {
    id: row.id, name: row.name, kind: row.kind, scope: row.scope,
    categoryId: row.categoryId, productId: row.productId,
    percentBps: row.percentBps,
    amountMinor: row.amountMinor === null ? null : BigInt(row.amountMinor),
    buyQuantity: row.buyQuantity, getQuantity: row.getQuantity,
    minSubtotalMinor: BigInt(row.minSubtotalMinor),
    startsAt: row.startsAt, endsAt: row.endsAt,
    isActive: row.isActive, createdAt: row.createdAt,
  };
}

/** Active, in-window offers for checkout pricing, oldest first. */
export async function loadActivePromotions(client: PoolClient, businessId: string): Promise<PromotionRule[]> {
  const { rows } = await client.query<PromotionRow>(`
    SELECT ${promotionColumns} ${promotionJoins}
    WHERE p.business_id = $1 AND p.is_active
      AND (p.starts_at IS NULL OR p.starts_at <= now())
      AND (p.ends_at IS NULL OR now() < p.ends_at)
    ORDER BY p.created_at, p.id
  `, [businessId]);
  return rows.map(toRule);
}

@Injectable()
export class PromotionService {
  constructor(@Inject(WorkspaceService) private readonly workspace: WorkspaceService) {}

  list(identity: Identity, businessId: string) {
    return this.workspace.inBusiness(identity, businessId, 'promotions.manage', async (client) => {
      const { rows } = await client.query<PromotionRow>(`
        SELECT ${promotionColumns} ${promotionJoins}
        WHERE p.business_id = $1 ORDER BY p.created_at DESC, p.id DESC LIMIT 200
      `, [businessId]);
      return { items: rows.map(asPromotion) };
    });
  }

  /** Checkout preview feed: the offers that can apply right now. */
  active(identity: Identity, businessId: string) {
    return this.workspace.inBusiness(identity, businessId, 'sales.write', async (client) => {
      const rules = await loadActivePromotions(client, businessId);
      return {
        items: rules.map((rule) => ({
          id: rule.id, name: rule.name, kind: rule.kind, scope: rule.scope,
          categoryId: rule.categoryId, productId: rule.productId,
          percentBps: rule.percentBps,
          amount: rule.amountMinor === null ? null : amountFromMinor(rule.amountMinor),
          buyQuantity: rule.buyQuantity, getQuantity: rule.getQuantity,
          minSubtotal: amountFromMinor(rule.minSubtotalMinor),
          startsAt: rule.startsAt, endsAt: rule.endsAt,
          isActive: rule.isActive, createdAt: rule.createdAt,
        })),
      };
    });
  }

  private async assertScope(client: PoolClient, businessId: string,
    input: z.output<typeof promotionCreate>) {
    if (input.categoryId) {
      const { rowCount } = await client.query(
        'SELECT 1 FROM categories WHERE business_id = $1 AND id = $2',
        [businessId, input.categoryId.toLowerCase()]);
      if (!rowCount) missing('Category not found.');
    }
    if (input.productId) {
      const { rowCount } = await client.query(
        'SELECT 1 FROM products WHERE business_id = $1 AND id = $2',
        [businessId, input.productId.toLowerCase()]);
      if (!rowCount) missing('Product not found.');
    }
  }

  private values(input: z.output<typeof promotionCreate>) {
    return [
      input.name, input.kind, input.scope,
      input.categoryId?.toLowerCase() ?? null, input.productId?.toLowerCase() ?? null,
      input.percentBps ?? null,
      input.amount === undefined ? null : decimalToInteger(input.amount, 2).toString(),
      input.buyQuantity ?? null, input.getQuantity ?? null,
      decimalToInteger(input.minSubtotal, 2).toString(),
      input.startsAt ?? null, input.endsAt ?? null, input.isActive,
    ];
  }

  create(identity: Identity, businessId: string, input: z.output<typeof promotionCreate>) {
    return this.workspace.inBusiness(identity, businessId, 'promotions.manage', async (client) => {
      await lockCheckoutPricing(client, businessId, 'exclusive');
      await this.assertScope(client, businessId, input);
      const { rows: [created] } = await client.query<{ id: string }>(`
        INSERT INTO promotions (business_id, name, kind, scope, category_id, product_id,
          percent_bps, amount_minor, buy_quantity, get_quantity, min_subtotal_minor,
          starts_at, ends_at, is_active, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id
      `, [businessId, ...this.values(input), identity.id]);
      if (!created) throw new Error('Promotion was not created.');
      await audit(client, { businessId, actorId: identity.id, action: 'create',
        entityType: 'promotion', entityId: created.id, details: { name: input.name, kind: input.kind, scope: input.scope } });
      const { rows: [row] } = await client.query<PromotionRow>(
        `SELECT ${promotionColumns} ${promotionJoins} WHERE p.business_id = $1 AND p.id = $2`,
        [businessId, created.id]);
      if (!row) throw new Error('Promotion was not created.');
      return asPromotion(row);
    });
  }

  update(identity: Identity, businessId: string, promotionId: string, input: z.output<typeof promotionUpdate>) {
    return this.workspace.inBusiness(identity, businessId, 'promotions.manage', async (client) => {
      await lockCheckoutPricing(client, businessId, 'exclusive');
      await this.assertScope(client, businessId, input);
      const { rowCount } = await client.query(`
        UPDATE promotions SET name = $3, kind = $4, scope = $5, category_id = $6,
          product_id = $7, percent_bps = $8, amount_minor = $9, buy_quantity = $10,
          get_quantity = $11, min_subtotal_minor = $12, starts_at = $13, ends_at = $14,
          is_active = $15, updated_at = now()
        WHERE business_id = $1 AND id = $2
      `, [businessId, promotionId.toLowerCase(), ...this.values(input)]);
      if (!rowCount) missing('Promotion not found.');
      await audit(client, { businessId, actorId: identity.id, action: 'update',
        entityType: 'promotion', entityId: promotionId.toLowerCase(),
        details: { name: input.name, kind: input.kind, scope: input.scope, isActive: input.isActive } });
      const { rows: [row] } = await client.query<PromotionRow>(
        `SELECT ${promotionColumns} ${promotionJoins} WHERE p.business_id = $1 AND p.id = $2`,
        [businessId, promotionId.toLowerCase()]);
      if (!row) missing('Promotion not found.');
      return asPromotion(row);
    });
  }

  remove(identity: Identity, businessId: string, promotionId: string) {
    return this.workspace.inBusiness(identity, businessId, 'promotions.manage', async (client) => {
      await lockCheckoutPricing(client, businessId, 'exclusive');
      // A promotion already recorded on sales is history: deleting it would
      // break the snapshot foreign key, so it can only be deactivated.
      const { rows: [used] } = await client.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM sale_promotions WHERE business_id = $1 AND promotion_id = $2',
        [businessId, promotionId.toLowerCase()]);
      if (used && used.count > 0) {
        const { rowCount } = await client.query(
          'UPDATE promotions SET is_active = false, updated_at = now() WHERE business_id = $1 AND id = $2',
          [businessId, promotionId.toLowerCase()]);
        if (!rowCount) missing('Promotion not found.');
        await audit(client, { businessId, actorId: identity.id, action: 'deactivate',
          entityType: 'promotion', entityId: promotionId.toLowerCase() });
        return { deleted: false, deactivated: true };
      }
      const { rowCount } = await client.query(
        'DELETE FROM promotions WHERE business_id = $1 AND id = $2',
        [businessId, promotionId.toLowerCase()]);
      if (!rowCount) missing('Promotion not found.');
      await audit(client, { businessId, actorId: identity.id, action: 'delete',
        entityType: 'promotion', entityId: promotionId.toLowerCase() });
      return { deleted: true, deactivated: false };
    });
  }
}

@ApiTags('Promotions')
@ApiBearerAuth()
@UseGuards(AuthGuard)
@Controller('businesses/:businessId/promotions')
export class PromotionController {
  constructor(@Inject(PromotionService) private readonly promotions: PromotionService) {}

  @Get()
  @ApiOperation({ summary: 'List promotions' })
  async list(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string) {
    return { data: await this.promotions.list(user, parse(id, businessId)) };
  }

  @Get('active')
  @ApiOperation({ summary: 'List promotions that can apply at checkout now' })
  async active(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string) {
    return { data: await this.promotions.active(user, parse(id, businessId)) };
  }

  @Post()
  @ApiOperation({ summary: 'Create a promotion' })
  @describeBody(promotionCreate)
  async create(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string, @Body() body: unknown) {
    return { data: await this.promotions.create(user, parse(id, businessId), parse(promotionCreate, body)) };
  }

  @Put(':promotionId')
  @ApiOperation({ summary: 'Update a promotion' })
  @describeBody(promotionUpdate)
  async update(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string,
    @Param('promotionId') promotionId: string, @Body() body: unknown) {
    return { data: await this.promotions.update(user, parse(id, businessId), parse(id, promotionId), parse(promotionUpdate, body)) };
  }

  @Delete(':promotionId')
  @ApiOperation({ summary: 'Delete a promotion, or deactivate it once it has applied to sales' })
  async remove(@CurrentIdentity() user: Identity, @Param('businessId') businessId: string,
    @Param('promotionId') promotionId: string) {
    return { data: await this.promotions.remove(user, parse(id, businessId), parse(id, promotionId)) };
  }
}
