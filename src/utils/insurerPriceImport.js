// Reads an insurer's price list from spreadsheet rows (first matching header row wins). Insurers send lists in
// many layouts, so the medicine and price columns are found by their headers rather than by position.

const MEDICINE_HEADERS = ['medicine', 'medicine name', 'drug', 'drug name', 'item', 'item name', 'product', 'product name', 'description', 'name', 'generic name']
const PRICE_HEADERS = ['price', 'unit price', 'insurer price', 'agreed price', 'tariff', 'amount', 'rate', 'price (ghs)', 'unit price (ghs)', 'price ghs', 'cost']

export const PRICE_IMPORT_MAX_ROWS = 5000
export const PRICE_IMPORT_MAX_FILE_BYTES = 5 * 1024 * 1024

const normalizeHeader = (value) =>
  String(value ?? '')
    .toLowerCase()
    .replace(/[_*:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const findColumn = (headerRow, candidates) => {
  const normalized = headerRow.map(normalizeHeader)
  for (const candidate of candidates) {
    const index = normalized.indexOf(candidate)
    if (index >= 0) return index
  }
  return normalized.findIndex((header) => header && candidates.some((candidate) => header.includes(candidate)))
}

export const parsePriceValue = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  const cleaned = String(value ?? '').replace(/ghs|gh₵|₵|cedis?/gi, '').replace(/,/g, '').trim()
  if (!cleaned) return null
  const number = Number(cleaned)
  return Number.isFinite(number) ? number : null
}

/**
 * @param {Array<Array<unknown>>} rows spreadsheet rows
 * @returns {{ prices: Array<{medicineName:string, price:number}>, skipped: Array<{row:number, reason:string}> }}
 */
export const parseInsurerPriceRows = (rows = []) => {
  const headerIndex = rows.slice(0, 15).findIndex((row) =>
    Array.isArray(row) && findColumn(row, MEDICINE_HEADERS) >= 0 && findColumn(row, PRICE_HEADERS) >= 0)
  if (headerIndex < 0) {
    throw new Error('Could not find the medicine and price columns. The first rows need headers such as "Medicine" and "Price".')
  }
  const header = rows[headerIndex]
  let medicineColumn = findColumn(header, MEDICINE_HEADERS)
  let priceColumn = findColumn(header, PRICE_HEADERS)
  if (medicineColumn === priceColumn) {
    // e.g. "Price" also matched a loose medicine header; prefer an exact medicine header.
    medicineColumn = header.map(normalizeHeader).findIndex((h, i) => i !== priceColumn && MEDICINE_HEADERS.includes(h))
    if (medicineColumn < 0) priceColumn = -1
  }
  if (medicineColumn < 0 || priceColumn < 0) {
    throw new Error('The medicine and price must be in separate columns.')
  }

  const prices = new Map()
  const skipped = []
  rows.slice(headerIndex + 1).forEach((row, offset) => {
    const rowNumber = headerIndex + offset + 2
    if (!Array.isArray(row) || row.every((cell) => String(cell ?? '').trim() === '')) return
    const medicineName = String(row[medicineColumn] ?? '').replace(/\s+/g, ' ').trim()
    const price = parsePriceValue(row[priceColumn])
    if (!medicineName) {
      skipped.push({ row: rowNumber, reason: 'No medicine name' })
      return
    }
    if (price === null || price < 0) {
      skipped.push({ row: rowNumber, reason: `No valid price for ${medicineName}` })
      return
    }
    prices.set(medicineName.toLowerCase(), { medicineName, price: Math.round(price * 100) / 100 })
  })

  const list = [...prices.values()]
  if (list.length === 0) throw new Error('No medicine prices were found under the header row.')
  if (list.length > PRICE_IMPORT_MAX_ROWS) {
    throw new Error(`A price list can have at most ${PRICE_IMPORT_MAX_ROWS.toLocaleString()} medicines.`)
  }
  return { prices: list, skipped }
}

/** Minimal CSV reader (quoted fields, commas and new lines inside quotes). */
export const parseCsvRows = (text) => {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  const input = String(text || '').replace(/^\uFEFF/, '')
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i += 1 }
      else if (char === '"') quoted = false
      else field += char
    } else if (char === '"') quoted = true
    else if (char === ',') { row.push(field); field = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i += 1
      row.push(field); rows.push(row); row = []; field = ''
    } else field += char
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows
}
