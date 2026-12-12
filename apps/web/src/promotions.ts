// Promotion preview for checkout. This mirrors the authoritative server
// calculation in apps/api/src/promotions.ts exactly, in minor units, so the
// total shown at the till is the total the server posts. The sale command
// carries the previewed total; if the active offers changed in between, the
// server conflicts with PROMOTION_CHANGED and the cashier reviews the new
// total instead of charging a different amount than shown.

export type PromotionKind = 'percent' | 'fixed' | 'buy_x_get_y'
export type PromotionScope = 'all' | 'category' | 'product'

export type ActivePromotion = {
  id: string
  name: string
  kind: PromotionKind
  scope: PromotionScope
  categoryId: string | null
  productId: string | null
  percentBps: number | null
  amount: string | null
  buyQuantity: number | null
  getQuantity: number | null
  minSubtotal: string
  startsAt: string | null
  endsAt: string | null
  isActive: boolean
  createdAt: string
}

export type PromotionLine = {
  productId: string
  categoryId: string | null
  quantityMilli: bigint
  unitPriceMinor: bigint
  totalMinor: bigint
}

export type AppliedPromotion = { promotionId: string; name: string; discountMinor: bigint }

function minor(value: string): bigint {
  const [whole = '0', decimals = ''] = value.split('.')
  return BigInt(whole) * 100n + BigInt(decimals.padEnd(2, '0'))
}

function scopeLines(rule: ActivePromotion, lines: PromotionLine[]): PromotionLine[] {
  if (rule.scope === 'all') return lines
  if (rule.scope === 'category') return lines.filter((line) => line.categoryId === rule.categoryId)
  return lines.filter((line) => line.productId === rule.productId)
}

function rawDiscount(rule: ActivePromotion, lines: PromotionLine[]): bigint {
  const scoped = scopeLines(rule, lines)
  const scopedTotal = scoped.reduce((sum, line) => sum + line.totalMinor, 0n)
  if (scopedTotal <= 0n) return 0n
  if (rule.kind === 'percent') {
    return (scopedTotal * BigInt(rule.percentBps ?? 0) + 5000n) / 10_000n
  }
  if (rule.kind === 'fixed') {
    const amount = rule.amount === null ? 0n : minor(rule.amount)
    return amount < scopedTotal ? amount : scopedTotal
  }
  const [line] = scoped
  if (!line || !rule.buyQuantity || !rule.getQuantity) return 0n
  const wholeUnits = line.quantityMilli / 1000n
  const groups = wholeUnits / BigInt(rule.buyQuantity + rule.getQuantity)
  const free = groups * BigInt(rule.getQuantity) * line.unitPriceMinor
  return free < line.totalMinor ? free : line.totalMinor
}

export function pricePromotions(
  lines: PromotionLine[],
  rules: ActivePromotion[],
  options: { manualDiscountMinor: bigint; now: Date },
): { applied: AppliedPromotion[]; totalMinor: bigint } {
  const subtotal = lines.reduce((sum, line) => sum + line.totalMinor, 0n)
  let headroom = subtotal - options.manualDiscountMinor - 1n
  if (headroom <= 0n) return { applied: [], totalMinor: 0n }
  const eligible = rules
    .filter((rule) => rule.isActive
      && (rule.startsAt === null || Date.parse(rule.startsAt) <= options.now.getTime())
      && (rule.endsAt === null || options.now.getTime() < Date.parse(rule.endsAt))
      && subtotal >= minor(rule.minSubtotal))
    .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)
      || left.id.localeCompare(right.id))
  const applied: AppliedPromotion[] = []
  let totalMinor = 0n
  for (const rule of eligible) {
    if (headroom <= 0n) break
    const raw = rawDiscount(rule, lines)
    const discountMinor = raw < headroom ? raw : headroom
    if (discountMinor <= 0n) continue
    applied.push({ promotionId: rule.id, name: rule.name, discountMinor })
    totalMinor += discountMinor
    headroom -= discountMinor
  }
  return { applied, totalMinor }
}
