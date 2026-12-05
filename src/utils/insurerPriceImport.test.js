import { describe, expect, it } from 'vitest'
import { parseCsvRows, parseInsurerPriceRows, parsePriceValue } from './insurerPriceImport'

describe('insurer price list import', () => {
  it('finds the columns by header, even below a title row', () => {
    const result = parseInsurerPriceRows([
      ['GLICO Healthcare – Pharmacy tariff 2026'],
      [],
      ['No.', 'Drug Name', 'Unit Price (GHS)'],
      [1, 'Amoxicillin 500mg', 35],
      [2, 'Paracetamol 500mg', 'GHS 2.50'],
      [3, '', 10],
      [4, 'Ibuprofen', 'n/a'],
      [5, 'amoxicillin 500mg', '1,030.4'],
    ])
    expect(result.prices).toEqual([
      { medicineName: 'amoxicillin 500mg', price: 1030.4 },
      { medicineName: 'Paracetamol 500mg', price: 2.5 },
    ])
    expect(result.skipped).toEqual([
      { row: 6, reason: 'No medicine name' },
      { row: 7, reason: 'No valid price for Ibuprofen' },
    ])
  })

  it('explains when the headers are missing or nothing is priced', () => {
    expect(() => parseInsurerPriceRows([['a', 'b'], ['x', 1]])).toThrow(/headers such as "Medicine" and "Price"/)
    expect(() => parseInsurerPriceRows([['Medicine', 'Price'], ['X', '']])).toThrow(/No medicine prices/)
  })

  it('reads prices written with currency and commas', () => {
    expect(parsePriceValue('₵ 1,250.00')).toBe(1250)
    expect(parsePriceValue(12.5)).toBe(12.5)
    expect(parsePriceValue('')).toBeNull()
  })

  it('reads CSV with quotes, commas and Windows line endings', () => {
    expect(parseCsvRows('﻿Medicine,Price\r\n"Vitamin C, 1000mg","12.00"\r\n"Say ""hi""",3\n')).toEqual([
      ['Medicine', 'Price'],
      ['Vitamin C, 1000mg', '12.00'],
      ['Say "hi"', '3'],
    ])
  })
})
