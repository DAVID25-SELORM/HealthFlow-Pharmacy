import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const sales = fs.readFileSync('src/pages/Sales.jsx', 'utf8')
const tierAccess = fs.readFileSync('supabase/functions/tier-access/index.ts', 'utf8')

describe('SALES-003 and INVENTORY-003', () => {
  it('refuses to add a no-price medicine at the till before it reaches the cart', () => {
    const addToCart = sales.slice(sales.indexOf('const addToCart = (drug) => {'), sales.indexOf('const updateQuantity'))
    expect(addToCart).toContain('isPriceMissing(drug)')
    expect(addToCart.indexOf('isPriceMissing(drug)')).toBeLessThan(addToCart.indexOf('setCart('))
    expect(addToCart).toContain('NO_PRICE_SALE_MESSAGE')
  })

  it('lets the server import a blank price, expiry date or quantity, but still checks anything typed', () => {
    const rows = tierAccess.slice(tierAccess.indexOf('const normalizedRows = drugs.map'), tierAccess.indexOf('for (const [index, drug] of normalizedRows.entries())'))
    expect(rows).toContain("isBlankInput(row.price) ? 0 : parseNonNegativeNumber(row.price, 'Price')")
    expect(rows).toContain("isBlankInput(row.quantity) ? 0 : parseNonNegativeNumber(row.quantity, 'Quantity')")
    expect(rows).toContain('NOT_SET_EXPIRY_DATE')
    expect(rows).toContain("assertRequiredText(row.expiry_date, 'Expiry date')")
  })
})
