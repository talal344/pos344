import assert from 'node:assert/strict'
import test from 'node:test'
import {
  code128Patterns, encodeCode128, expandLabels, isEncodableBarcode, labelBarcodeValue,
  labelSizes, labelsPerPage, maxLabelsPerPrint, paginateLabels,
} from '../src/barcode.ts'

test('pattern table is structurally valid Code 128', () => {
  assert.equal(code128Patterns.length, 107)
  assert.equal(new Set(code128Patterns).size, 107)
  for (const [value, pattern] of code128Patterns.entries()) {
    const widths = [...pattern].map(Number)
    assert.ok(widths.every((width) => width >= 1 && width <= 4), `value ${value}`)
    if (value === 106) {
      assert.equal(pattern.length, 7)
      assert.equal(widths.reduce((sum, width) => sum + width, 0), 13)
    } else {
      assert.equal(pattern.length, 6, `value ${value}`)
      assert.equal(widths.reduce((sum, width) => sum + width, 0), 11, `value ${value}`)
    }
  }
  assert.equal(code128Patterns[103], '211412') // Start A
  assert.equal(code128Patterns[104], '211214') // Start B
  assert.equal(code128Patterns[105], '211232') // Start C
  assert.equal(code128Patterns[106], '2331112') // Stop
})

test('encodes subset B text with the standard checksum', () => {
  const encoded = encodeCode128('A')
  assert.deepEqual(encoded.values, [104, 33, 34, 106])
  assert.equal(encoded.checksum, 34)
  assert.equal(encoded.modules, 11 * 3 + 13)
  assert.equal(encoded.runs[0]?.bar, true)
  assert.equal(encoded.runs.at(-1)?.bar, true)
})

test('packs even digit runs into subset C', () => {
  const encoded = encodeCode128('123456')
  assert.deepEqual(encoded.values, [105, 12, 34, 56, 44, 106])
  assert.equal(encoded.checksum, (105 + 12 + 2 * 34 + 3 * 56) % 103)
})

test('switches subsets for mixed SKU values', () => {
  // Short digit run stays in subset B.
  assert.deepEqual(encodeCode128('CODE128').values, [104, 35, 47, 36, 37, 17, 18, 24, 26, 106])
  // Long digit run switches to C and back for the trailing letter.
  const mixed = encodeCode128('AB123456C')
  assert.deepEqual(mixed.values.slice(0, -2), [104, 33, 34, 99, 12, 34, 56, 100, 35])
  // Odd digit run keeps one digit in B before switching.
  const odd = encodeCode128('AB1234567')
  assert.deepEqual(odd.values.slice(0, -2), [104, 33, 34, 17, 99, 23, 45, 67])
  // Leading odd digit run starts in C and finishes the last digit in B.
  const leading = encodeCode128('12345A')
  assert.deepEqual(leading.values.slice(0, -2), [105, 12, 34, 100, 21, 33])
})

test('checksum matches the Code 128 formula for varied inputs', () => {
  for (const value of ['TEST-001', '896100000001', 'Soap 250g', 'IMP-002', 'a b c', '!!!!!!!!']) {
    const { values, checksum } = encodeCode128(value)
    const expected = values.slice(0, -2)
      .reduce((sum, symbol, position) => sum + symbol * Math.max(position, 1), 0) % 103
    assert.equal(checksum, expected, value)
    assert.equal(values.at(-2), checksum)
    assert.equal(values.at(-1), 106)
  }
})

test('rejects values that cannot be printed', () => {
  for (const value of ['', 'café', 'line\nbreak', 'x'.repeat(65)]) {
    assert.equal(isEncodableBarcode(value), false, JSON.stringify(value))
    assert.throws(() => encodeCode128(value))
  }
  assert.equal(isEncodableBarcode('896100000001'), true)
  assert.equal(labelBarcodeValue({ barcode: ' 8961 ', sku: 'SKU-1' }), '8961')
  assert.equal(labelBarcodeValue({ barcode: null, sku: 'SKU-1' }), 'SKU-1')
  assert.equal(labelBarcodeValue({ barcode: '  ', sku: 'SKU-1' }), 'SKU-1')
})

test('label sizes describe real sheets and thermal rolls', () => {
  for (const size of labelSizes) {
    assert.equal(labelsPerPage(size), size.columns * size.rows)
    assert.ok(size.marginLeft * 2 + size.columns * size.width <= size.pageWidth + 0.01, size.id)
    assert.ok(size.marginTop * 2 + size.rows * size.height <= size.pageHeight + 0.01, size.id)
  }
  assert.equal(labelsPerPage(labelSizes[0]!), 24)
  assert.equal(labelSizes.filter((size) => size.thermal).every((size) => labelsPerPage(size) === 1), true)
})

test('expands selections with per-product and total caps', () => {
  assert.deepEqual(expandLabels([{ item: 'a', quantity: 2 }, { item: 'b', quantity: 1 }]), ['a', 'a', 'b'])
  assert.equal(expandLabels([{ item: 'a', quantity: 9999 }]).length, 500)
  assert.equal(expandLabels([{ item: 'a', quantity: 0 }, { item: 'b', quantity: -3 }]).length, 0)
  const many = expandLabels(Array.from({ length: 10 }, (_, index) => ({ item: index, quantity: 500 })))
  assert.equal(many.length, maxLabelsPerPrint)
})

test('paginates sheets with a skip offset for partly used sheets', () => {
  const sheet = labelSizes[0]!
  const pages = paginateLabels(['a', 'b', 'c'], sheet, 22)
  assert.equal(pages.length, 2)
  assert.equal(pages[0]?.length, 24)
  assert.deepEqual(pages[0]?.slice(22), ['a', 'b'])
  assert.equal(pages[1]?.[0], 'c')
  assert.equal(pages[1]?.filter(Boolean).length, 1)
  // Skip is clamped to one sheet and ignored for thermal rolls.
  assert.equal(paginateLabels(['a'], sheet, 999)[0]?.indexOf('a'), 23)
  const thermal = labelSizes.find((size) => size.thermal)!
  assert.deepEqual(paginateLabels(['a', 'b'], thermal, 5), [['a'], ['b']])
  assert.deepEqual(paginateLabels([], sheet), [])
})
