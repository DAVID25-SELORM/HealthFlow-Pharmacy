import { backupDatabase, db, nowIso } from './db.js'

// ✅ SQLITE CORRUPTION FIX START
const LARGE_INVENTORY_IMPORT_BACKUP_THRESHOLD = 100
// ✅ SQLITE CORRUPTION FIX END

const searchStatement = db.prepare(`
  SELECT *
  FROM drugs
  WHERE quantity > 0
    AND (
      @term = ''
      OR lower(name) LIKE @likeTerm
      OR lower(COALESCE(brand_name, '')) LIKE @likeTerm
      OR lower(COALESCE(generic_name, '')) LIKE @likeTerm
      OR lower(COALESCE(batch_number, '')) LIKE @likeTerm
      OR lower(COALESCE(nhis_code, '')) LIKE @likeTerm
      OR lower(COALESCE(barcode, '')) LIKE @likeTerm
    )
  ORDER BY name ASC
  LIMIT @limit
`)

const listStatement = db.prepare(`
  SELECT *
  FROM drugs
  WHERE (@branchId = '' OR branch_id IS NULL OR branch_id = @branchId)
  ORDER BY name ASC, batch_number ASC, id ASC
  LIMIT @limit
`)

const countInventoryStatement = db.prepare(`
  SELECT COUNT(*) AS count
  FROM drugs
`)

const upsertDrug = db.prepare(`
  INSERT INTO drugs (
    id, name, brand_name, generic_name, batch_number, barcode, expiry_date, quantity, unit, price, cost_price,
    nhis_code, nhis_price, nhis_unit, is_nhis_listed, sale_on_return,
    -- ✅ NHIS PHARMACY LEVEL PATCH START
    medicine_access_level, required_pharmacy_level,
    -- ✅ NHIS PHARMACY LEVEL PATCH END
    branch_id, supplier, category, description, reorder_level, status, updated_at, sync_status
  )
  VALUES (
    @id, @name, @brand_name, @generic_name, @batch_number, @barcode, @expiry_date, @quantity, @unit, @price, @cost_price,
    @nhis_code, @nhis_price, @nhis_unit, @is_nhis_listed, @sale_on_return,
    -- ✅ NHIS PHARMACY LEVEL PATCH START
    @medicine_access_level, @required_pharmacy_level,
    -- ✅ NHIS PHARMACY LEVEL PATCH END
    @branch_id, @supplier, @category, @description, @reorder_level, @status, @updated_at, 'synced'
  )
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    brand_name = excluded.brand_name,
    generic_name = excluded.generic_name,
    batch_number = excluded.batch_number,
    barcode = excluded.barcode,
    expiry_date = excluded.expiry_date,
    quantity = CASE
      WHEN drugs.sync_status = 'pending' THEN drugs.quantity
      ELSE excluded.quantity
    END,
    unit = excluded.unit,
    price = excluded.price,
    cost_price = excluded.cost_price,
    nhis_code = excluded.nhis_code,
    nhis_price = excluded.nhis_price,
    nhis_unit = excluded.nhis_unit,
    is_nhis_listed = excluded.is_nhis_listed,
    sale_on_return = excluded.sale_on_return,
    -- ✅ NHIS PHARMACY LEVEL PATCH START
    medicine_access_level = excluded.medicine_access_level,
    required_pharmacy_level = excluded.required_pharmacy_level,
    -- ✅ NHIS PHARMACY LEVEL PATCH END
    branch_id = excluded.branch_id,
    supplier = COALESCE(excluded.supplier, drugs.supplier),
    category = COALESCE(excluded.category, drugs.category),
    description = COALESCE(excluded.description, drugs.description),
    reorder_level = COALESCE(excluded.reorder_level, drugs.reorder_level),
    status = COALESCE(excluded.status, drugs.status),
    updated_at = excluded.updated_at,
    sync_status = CASE
      WHEN drugs.sync_status = 'pending' THEN drugs.sync_status
      ELSE 'synced'
    END
`)

const deleteDrugSearchTokens = db.prepare(`DELETE FROM inventory_search_tokens WHERE drug_id = ?`)
const deleteDrugBarcodes = db.prepare(`DELETE FROM barcodes WHERE drug_id = ?`)
const deleteDrugById = db.prepare(`DELETE FROM drugs WHERE id = ?`)
const upsertDrugBarcode = db.prepare(`
  INSERT INTO barcodes (barcode, drug_id, updated_at)
  VALUES (@barcode, @drugId, @updatedAt)
  ON CONFLICT(barcode) DO UPDATE SET
    drug_id = excluded.drug_id,
    updated_at = excluded.updated_at
`)
const insertSearchToken = db.prepare(`
  INSERT OR IGNORE INTO inventory_search_tokens (drug_id, token, created_at)
  VALUES (@drugId, @token, @createdAt)
`)

const setMeta = db.prepare(`
  INSERT INTO branch_meta (key, value, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET
    value = excluded.value,
    updated_at = excluded.updated_at
`)

const getMeta = db.prepare('SELECT value, updated_at FROM branch_meta WHERE key = ?')

const normalizeSearchTerm = (value = '') =>
  String(value)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')

const extractSearchTokens = (value = '') =>
  [...new Set(normalizeSearchTerm(value).split(' ').filter(Boolean))]

const hasUnsafeDisplayName = (drug = {}) => /[<>]/.test(String(drug.name || ''))

export const indexDrug = (drug = {}) => {
  deleteDrugSearchTokens.run(drug.id)
  deleteDrugBarcodes.run(drug.id)

  const timestamp = drug.updated_at || nowIso()
  const barcodeValue = String(drug.barcode || '').trim()
  if (barcodeValue) {
    upsertDrugBarcode.run({
      barcode: barcodeValue.toLowerCase(),
      drugId: drug.id,
      updatedAt: timestamp,
    })
  }

  const tokenSource = [
    drug.name,
    drug.brand_name,
    drug.generic_name,
    drug.batch_number,
    drug.nhis_code,
    barcodeValue,
  ]
    .filter(Boolean)
    .join(' ')

  for (const token of extractSearchTokens(tokenSource)) {
    insertSearchToken.run({
      drugId: drug.id,
      token,
      createdAt: timestamp,
    })
  }
}

export const searchLocalInventory = ({ term = '', limit = 30 } = {}) => {
  const normalizedTerm = normalizeSearchTerm(term)
  const maxResults = Math.min(Math.max(Number(limit) || 30, 1), 100)

  if (!normalizedTerm) {
    return searchStatement.all({
      term: normalizedTerm,
      likeTerm: '%',
      limit: maxResults,
    }).filter((drug) => !hasUnsafeDisplayName(drug))
  }

  const barcodeTerm = normalizedTerm.replace(/\s+/g, '')
  if (barcodeTerm) {
    const barcodeResults = db.prepare(`
      SELECT d.*
      FROM drugs d
      JOIN barcodes b ON b.drug_id = d.id
      WHERE lower(b.barcode) = ?
        AND d.quantity > 0
      ORDER BY d.name ASC
      LIMIT ?
    `).all(barcodeTerm, maxResults)

    if (barcodeResults.length) {
      return barcodeResults.filter((drug) => !hasUnsafeDisplayName(drug))
    }
  }

  const searchTokens = extractSearchTokens(normalizedTerm)
  const likeTerm = `%${normalizedTerm}%`

  if (searchTokens.length > 0) {
    const placeholders = searchTokens.map(() => '?').join(',')
    const tokenPrefixes = searchTokens.map((token) => `${token}%`)
    const prefixConditions = tokenPrefixes.map(() => 's.token LIKE ?').join(' OR ')
    return db
      .prepare(`
        SELECT DISTINCT d.*
        FROM drugs d
        LEFT JOIN inventory_search_tokens s ON s.drug_id = d.id
        WHERE d.quantity > 0
          AND (
            lower(d.name) LIKE ?
            OR lower(COALESCE(d.brand_name, '')) LIKE ?
            OR lower(COALESCE(d.generic_name, '')) LIKE ?
            OR lower(COALESCE(d.batch_number, '')) LIKE ?
            OR lower(COALESCE(d.nhis_code, '')) LIKE ?
            OR lower(COALESCE(d.barcode, '')) LIKE ?
            OR s.token IN (${placeholders})
            OR ${prefixConditions}
          )
        ORDER BY d.name ASC
        LIMIT ?
      `)
      .all(
        likeTerm,
        likeTerm,
        likeTerm,
        likeTerm,
        likeTerm,
        likeTerm,
        ...searchTokens,
        ...tokenPrefixes,
        maxResults
      )
      .filter((drug) => !hasUnsafeDisplayName(drug))
  }

  return searchStatement.all({
    term: normalizedTerm,
    likeTerm,
    limit: maxResults,
  }).filter((drug) => !hasUnsafeDisplayName(drug))
}

export const listLocalInventory = ({ branchId = '', limit = 5000 } = {}) => {
  const maxResults = Math.min(Math.max(Number(limit) || 5000, 1), 20000)
  return listStatement.all({
    branchId: String(branchId || '').trim(),
    limit: maxResults,
  })
}

export const deleteLocalInventoryDrug = (id) => {
  const drugId = String(id || '').trim()
  if (!drugId) {
    throw new Error('Drug id is required.')
  }

  const removeDrug = db.transaction(() => {
    deleteDrugSearchTokens.run(drugId)
    deleteDrugBarcodes.run(drugId)
    return deleteDrugById.run(drugId).changes
  })

  return { id: drugId, deleted: removeDrug() > 0 }
}

const upsertDrugWithIndex = (drug) => {
  upsertDrug.run({
    id: drug.id,
    name: drug.name,
    brand_name: drug.brand_name || null,
    generic_name: drug.generic_name || null,
    batch_number: drug.batch_number || null,
    barcode: drug.barcode || null,
    expiry_date: drug.expiry_date || null,
    quantity: Number(drug.quantity || 0),
    unit: drug.unit || null,
    price: Number(drug.price || 0),
    cost_price: drug.cost_price == null ? null : Number(drug.cost_price),
    nhis_code: drug.nhis_code || null,
    nhis_price: drug.nhis_price == null ? null : Number(drug.nhis_price),
    nhis_unit: drug.nhis_unit || null,
    is_nhis_listed: drug.is_nhis_listed ? 1 : 0,
    sale_on_return: drug.sale_on_return ? 1 : 0,
    // ✅ NHIS PHARMACY LEVEL PATCH START
    medicine_access_level: drug.medicine_access_level || null,
    required_pharmacy_level: drug.required_pharmacy_level || null,
    // ✅ NHIS PHARMACY LEVEL PATCH END
    branch_id: drug.branch_id || null,
    supplier: drug.supplier ?? null,
    category: drug.category ?? null,
    description: drug.description ?? null,
    reorder_level: drug.reorder_level == null ? null : Number(drug.reorder_level),
    status: drug.status ?? null,
    updated_at: drug.updated_at || nowIso(),
  })
  indexDrug(drug)
}

// Only for a complete full snapshot: drops stock the cloud no longer sends (deleted, deactivated or moved).
// A row with a change still waiting to reach the cloud is never touched.
const removeDrugsMissingFromSnapshot = (rows) => {
  db.exec('CREATE TEMP TABLE IF NOT EXISTS snapshot_drug_ids (id TEXT PRIMARY KEY)')
  db.exec('DELETE FROM snapshot_drug_ids')
  const remember = db.prepare('INSERT OR IGNORE INTO snapshot_drug_ids (id) VALUES (?)')
  for (const drug of rows) remember.run(drug.id)
  const missing = db.prepare(
    "SELECT id FROM drugs WHERE sync_status = 'synced' AND id NOT IN (SELECT id FROM snapshot_drug_ids)"
  ).all()
  for (const { id } of missing) {
    deleteDrugSearchTokens.run(id)
    deleteDrugBarcodes.run(id)
    deleteDrugById.run(id)
  }
  db.exec('DELETE FROM snapshot_drug_ids')
  return missing.length
}

export const importInventorySnapshot = (drugs = [], { replaceMissing = false } = {}) => {
  const timestamp = nowIso()
  const rows = Array.isArray(drugs) ? drugs : []

  // ✅ SQLITE CORRUPTION FIX START
  if (rows.length >= LARGE_INVENTORY_IMPORT_BACKUP_THRESHOLD) {
    const backupPath = backupDatabase('before-inventory-import')
    console.log(`SQLite backup created before inventory import: ${backupPath}`)
  }

  let removed = 0
  const importSnapshot = db.transaction(() => {
    // An empty answer is never treated as "the pharmacy has no stock".
    if (replaceMissing && rows.length > 0) removed = removeDrugsMissingFromSnapshot(rows)
    for (const drug of rows) {
      upsertDrugWithIndex(drug)
    }

    const cachedCount = Number(countInventoryStatement.get()?.count || 0)
    setMeta.run('last_inventory_import_at', timestamp, timestamp)
    setMeta.run('last_inventory_import_count', String(cachedCount), timestamp)
    return cachedCount
  })

  const cachedCount = importSnapshot()
  return { imported: rows.length, removed, cachedCount, importedAt: timestamp }
  // ✅ SQLITE CORRUPTION FIX END
}

export const getInventoryImportStatus = () => ({
  lastInventoryImportAt: getMeta.get('last_inventory_import_at')?.value || null,
  lastInventoryImportCount: Number(getMeta.get('last_inventory_import_count')?.value || 0),
})
