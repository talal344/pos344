// Quick Sale exact-money helpers. All amounts are minor units (bigint) and
// quantities are milli-units, matching the checkout arithmetic in Sales.tsx.

export function units(value: string, depth: number): bigint {
  const [whole = '0', decimals = ''] = value.split('.')
  return BigInt(whole || '0') * (10n ** BigInt(depth)) + BigInt(decimals.padEnd(depth, '0') || '0')
}

export function decimal(total: bigint): string {
  return `${total / 100n}.${String(total % 100n).padStart(2, '0')}`
}

export function quantityText(milli: bigint): string {
  return `${milli / 1000n}.${String(milli % 1000n).padStart(3, '0')}`.replace(/\.?0+$/, '')
}

export type QuickLine = { productId: string; price: string; quantityMilli: bigint }

export function lineTotalMinor(line: QuickLine): bigint {
  return (line.quantityMilli * units(line.price, 2) + 500n) / 1000n
}

export function cartTotals(lines: QuickLine[], taxRateBps: number, promotionMinor = 0n) {
  const subtotal = lines.reduce((sum, line) => sum + lineTotalMinor(line), 0n)
  const revenue = subtotal - promotionMinor
  const tax = revenue > 0n ? (revenue * BigInt(taxRateBps) + 5000n) / 10_000n : 0n
  return { subtotal, tax, total: revenue + tax }
}

/** Add one unit, capped at sellable stock. Returns the new quantity in milli-units. */
export function addOne(currentMilli: bigint, sellableStock: string): bigint {
  const available = units(sellableStock, 3)
  const next = currentMilli + 1000n
  return next < available ? next : available
}

/** Step quantity by whole units within [0, sellable stock]. */
export function stepQuantity(currentMilli: bigint, step: 1 | -1, sellableStock: string): bigint {
  const available = units(sellableStock, 3)
  const next = currentMilli + BigInt(step) * 1000n
  if (next <= 0n) return 0n
  return next < available ? next : available
}

const denominationsMinor = [1000n, 2000n, 5000n, 10_000n, 50_000n, 100_000n, 500_000n]

/**
 * Tender buttons for a cash total: exact amount first, then the smallest
 * round amounts a customer would hand over (total rounded up to common
 * note denominations), each with its change. Exact bigint arithmetic.
 */
export function tenderOptions(totalMinor: bigint): { tendered: bigint; change: bigint }[] {
  if (totalMinor <= 0n) return []
  const options = [{ tendered: totalMinor, change: 0n }]
  const seen = new Set([totalMinor])
  for (const denomination of denominationsMinor) {
    const rounded = ((totalMinor + denomination - 1n) / denomination) * denomination
    if (rounded > totalMinor && !seen.has(rounded)) {
      seen.add(rounded)
      options.push({ tendered: rounded, change: rounded - totalMinor })
    }
    if (options.length >= 5) break
  }
  return options
}
