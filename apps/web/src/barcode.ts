// Code 128 barcode encoding (subsets B and C) and label-sheet layout logic.
// Pure functions with no dependencies so they can be unit tested directly and
// rendered as inline SVG bars by the label printing screen.

/** Bar/space width patterns for Code 128 values 0-106 (106 is Stop). */
export const code128Patterns: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]

const startB = 104
const startC = 105
const toC = 99
const toB = 100
const stop = 106
export const maxBarcodeLength = 64

export type BarcodeRun = { bar: boolean; width: number }
export type EncodedBarcode = {
  /** Symbol values including start, checksum and stop. */
  values: number[]
  checksum: number
  /** Alternating bar/space runs, starting and ending with a bar. */
  runs: BarcodeRun[]
  /** Total width in modules, excluding quiet zones. */
  modules: number
}

export function isEncodableBarcode(value: string): boolean {
  return value.length > 0 && value.length <= maxBarcodeLength &&
    [...value].every((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) <= 126)
}

/**
 * Encode printable ASCII as Code 128. Subset B covers the full printable
 * range; long digit runs switch to subset C, which packs two digits per
 * symbol, so numeric barcodes stay narrow enough to scan on small labels.
 */
export function encodeCode128(value: string): EncodedBarcode {
  if (!isEncodableBarcode(value)) {
    throw new Error(`"${value}" cannot be printed as a Code 128 barcode. Use printable ASCII characters.`)
  }
  const digitRun = (from: number) => {
    let count = 0
    while (from + count < value.length && value[from + count]! >= '0' && value[from + count]! <= '9') count += 1
    return count
  }
  const values: number[] = []
  let subset: 'B' | 'C' = digitRun(0) >= 4 ? 'C' : 'B'
  values.push(subset === 'C' ? startC : startB)
  let index = 0
  while (index < value.length) {
    if (subset === 'C') {
      if (digitRun(index) >= 2) {
        values.push(Number(value.slice(index, index + 2)))
        index += 2
      } else {
        values.push(toB)
        subset = 'B'
      }
      continue
    }
    const run = digitRun(index)
    const atEnd = index + run === value.length
    if (run >= 6 || (run >= 4 && atEnd && run % 2 === 0)) {
      // Keep an odd leading digit in subset B so subset C receives pairs.
      if (run % 2 === 1) {
        values.push(value.charCodeAt(index) - 32)
        index += 1
      }
      values.push(toC)
      subset = 'C'
      continue
    }
    values.push(value.charCodeAt(index) - 32)
    index += 1
  }
  const checksum = values.reduce((sum, symbol, position) => sum + symbol * Math.max(position, 1), 0) % 103
  // The start symbol counts once, not zero times: position 0 uses weight 1
  // via Math.max above, matching (start + sum of position * value) mod 103.
  values.push(checksum, stop)
  const runs: BarcodeRun[] = []
  for (const symbol of values) {
    const pattern = code128Patterns[symbol]!
    for (let part = 0; part < pattern.length; part += 1) {
      runs.push({ bar: part % 2 === 0, width: Number(pattern[part]) })
    }
  }
  return { values, checksum, runs, modules: runs.reduce((sum, run) => sum + run.width, 0) }
}

/** The value printed on a product label: its barcode, falling back to SKU. */
export function labelBarcodeValue(product: { barcode: string | null; sku: string }): string {
  return product.barcode?.trim() || product.sku
}

export type LabelSize = {
  id: string
  label: string
  /** Label dimensions in millimetres. */
  width: number
  height: number
  columns: number
  rows: number
  /** Printed page size in millimetres (A4 sheet or single thermal label). */
  pageWidth: number
  pageHeight: number
  /** Page margins in millimetres for sheet layouts; thermal labels use 0. */
  marginTop: number
  marginLeft: number
  thermal: boolean
}

export const labelSizes: readonly LabelSize[] = [
  { id: 'a4-24', label: 'A4 sheet · 24 labels (63.5 × 33.9 mm)', width: 63.5, height: 33.9, columns: 3, rows: 8, pageWidth: 210, pageHeight: 297, marginTop: 12.9, marginLeft: 9.75, thermal: false },
  { id: 'a4-65', label: 'A4 sheet · 65 labels (38.1 × 21.2 mm)', width: 38.1, height: 21.2, columns: 5, rows: 13, pageWidth: 210, pageHeight: 297, marginTop: 10.7, marginLeft: 9.75, thermal: false },
  { id: 'a4-14', label: 'A4 sheet · 14 labels (99.1 × 38.1 mm)', width: 99.1, height: 38.1, columns: 2, rows: 7, pageWidth: 210, pageHeight: 297, marginTop: 15.15, marginLeft: 5.9, thermal: false },
  { id: 'thermal-50x30', label: 'Thermal roll · 50 × 30 mm', width: 50, height: 30, columns: 1, rows: 1, pageWidth: 50, pageHeight: 30, marginTop: 0, marginLeft: 0, thermal: true },
  { id: 'thermal-40x30', label: 'Thermal roll · 40 × 30 mm', width: 40, height: 30, columns: 1, rows: 1, pageWidth: 40, pageHeight: 30, marginTop: 0, marginLeft: 0, thermal: true },
]

export const labelsPerPage = (size: LabelSize) => size.columns * size.rows
export const maxLabelsPerPrint = 2000
export const maxLabelsPerProduct = 500

/** Expand product selections into one entry per printed label. */
export function expandLabels<T>(selections: ReadonlyArray<{ item: T; quantity: number }>): T[] {
  const labels: T[] = []
  for (const { item, quantity } of selections) {
    const count = Math.min(Math.max(Math.floor(quantity) || 0, 0), maxLabelsPerProduct)
    for (let index = 0; index < count; index += 1) labels.push(item)
  }
  return labels.slice(0, maxLabelsPerPrint)
}

/**
 * Split labels into printed pages. `skip` leaves that many blank positions at
 * the start of the first sheet so a partly used A4 sheet can be reused.
 */
export function paginateLabels<T>(labels: readonly T[], size: LabelSize, skip = 0): Array<Array<T | null>> {
  const perPage = labelsPerPage(size)
  const blanks = size.thermal ? 0 : Math.min(Math.max(Math.floor(skip) || 0, 0), perPage - 1)
  const cells: Array<T | null> = [...Array<null>(blanks).fill(null), ...labels]
  const pages: Array<Array<T | null>> = []
  for (let index = 0; index < cells.length; index += perPage) {
    const page = cells.slice(index, index + perPage)
    while (page.length < perPage) page.push(null)
    pages.push(page)
  }
  return pages
}
