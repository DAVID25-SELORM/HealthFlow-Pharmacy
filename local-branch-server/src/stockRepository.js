import { config } from './config.js'
import { createId, db, json, nowIso } from './db.js'
import { indexDrug } from './inventoryRepository.js'

// Stock changes made on the pharmacy server while the cloud may be unreachable.
// New medicines and detail edits are saved here first; the quantity change travels to the cloud as a
// +/- difference (never an absolute number) so two tills or a cloud edit cannot overwrite each other.

const getDrug = db.prepare('SELECT * FROM drugs WHERE id = ?')
const insertOutbox = db.prepare(`
  INSERT INTO sync_outbox (id, event_type, entity_type, entity_id, payload_json, status, created_at, updated_at)
  VALUES (@id, @eventType, @entityType, @entityId, @payloadJson, 'pending', @createdAt, @createdAt)
`)
const insertMovement = db.prepare(`
  INSERT INTO stock_movements (
    id, drug_id, movement_type, quantity, previous_quantity, new_quantity,
    reference_id, notes, created_by, created_at, sync_status
  ) VALUES (
    @id, @drugId, @movementType, @quantity, @previousQuantity, @newQuantity,
    @referenceId, @notes, @createdBy, @createdAt, 'pending'
  )
`)

// camelCase request field -> [column, kind]
const FIELD_MAP = {
  name: ['name', 'text'],
  batchNumber: ['batch_number', 'text'],
  barcode: ['barcode', 'text'],
  expiryDate: ['expiry_date', 'text'],
  unit: ['unit', 'text'],
  price: ['price', 'money'],
  costPrice: ['cost_price', 'money'],
  nhisCode: ['nhis_code', 'text'],
  nhisPrice: ['nhis_price', 'money'],
  nhisUnit: ['nhis_unit', 'text'],
  isNhisListed: ['is_nhis_listed', 'bool'],
  saleOnReturn: ['sale_on_return', 'bool'],
  medicineAccessLevel: ['medicine_access_level', 'text'],
  requiredPharmacyLevel: ['required_pharmacy_level', 'text'],
}

const clean = (kind, value, label) => {
  if (kind === 'bool') return value ? 1 : 0
  if (kind === 'money') {
    if (value === null || value === undefined || value === '') return null
    const number = Number(value)
    if (!Number.isFinite(number) || number < 0) throw new Error(`${label} must be zero or more.`)
    return Math.round(number * 100) / 100
  }
  const text = String(value ?? '').trim()
  return text || null
}

const readFields = (input = {}, { partial }) => {
  const out = {}
  for (const [key, [column, kind]] of Object.entries(FIELD_MAP)) {
    if (partial && !Object.prototype.hasOwnProperty.call(input, key)) continue
    out[column] = clean(kind, input[key], key)
  }
  return out
}

const readQuantity = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) throw new Error('Quantity must be zero or more.')
  return Math.round(number * 100) / 100
}

const assertSafeName = (name) => {
  if (!name) throw new Error('Drug name is required.')
  if (/[<>]/.test(name)) throw new Error('Drug name contains characters that are not allowed.')
}

const queue = (eventType, entityId, payload, createdAt) =>
  insertOutbox.run({
    id: createId(),
    eventType,
    entityType: 'drugs',
    entityId,
    payloadJson: json(payload),
    createdAt,
  })

const recordMovement = ({ drug, delta, userId, notes, createdAt }) => {
  const id = createId()
  const previous = Number(drug.quantity || 0)
  const next = Math.round((previous + delta) * 100) / 100
  const movementType = delta > 0 ? 'purchase' : 'adjustment'
  insertMovement.run({
    id,
    drugId: drug.id,
    movementType,
    quantity: delta,
    previousQuantity: previous,
    newQuantity: next,
    referenceId: null,
    notes: notes || null,
    createdBy: userId || null,
    createdAt,
  })
  queue('stock.adjusted', drug.id, {
    local_id: id,
    drug_id: drug.id,
    delta,
    movement_type: movementType,
    notes: notes || null,
    created_by: userId || null,
    created_at: createdAt,
  }, createdAt)
  return next
}

export const createLocalDrug = db.transaction(({ userId, drug = {} }) => {
  const fields = readFields(drug, { partial: false })
  assertSafeName(fields.name)
  const quantity = readQuantity(drug.quantity ?? 0)
  if (fields.price === null) throw new Error('Price is required.')
  const createdAt = nowIso()
  const row = {
    id: createId(),
    ...fields,
    quantity,
    unit: fields.unit || 'tablet',
    branch_id: String(drug.branchId || config.branchId || '').trim() || null,
    updated_at: createdAt,
  }
  db.prepare(`
    INSERT INTO drugs (
      id, name, batch_number, barcode, expiry_date, quantity, unit, price, cost_price,
      nhis_code, nhis_price, nhis_unit, is_nhis_listed, sale_on_return,
      medicine_access_level, required_pharmacy_level, branch_id, updated_at, sync_status
    ) VALUES (
      @id, @name, @batch_number, @barcode, @expiry_date, @quantity, @unit, @price, @cost_price,
      @nhis_code, @nhis_price, @nhis_unit, @is_nhis_listed, @sale_on_return,
      @medicine_access_level, @required_pharmacy_level, @branch_id, @updated_at, 'pending'
    )
  `).run(row)
  indexDrug(row)
  queue('drug.created', row.id, {
    local_drug_id: row.id,
    created_by: userId || null,
    drug: { ...row, is_nhis_listed: Boolean(row.is_nhis_listed), sale_on_return: Boolean(row.sale_on_return) },
  }, createdAt)
  return getDrug.get(row.id)
})

export const updateLocalDrug = db.transaction(({ userId, drugId, drug = {}, notes = '' }) => {
  const existing = getDrug.get(String(drugId || '').trim())
  if (!existing) throw new Error('Drug not found on this pharmacy server.')
  const createdAt = nowIso()

  const incoming = readFields(drug, { partial: true })
  if (Object.prototype.hasOwnProperty.call(incoming, 'name')) assertSafeName(incoming.name)
  const changed = {}
  for (const [column, value] of Object.entries(incoming)) {
    if ((existing[column] ?? null) !== value) changed[column] = value
  }

  let delta = 0
  if (Object.prototype.hasOwnProperty.call(drug, 'quantity')) {
    delta = Math.round((readQuantity(drug.quantity) - Number(existing.quantity || 0)) * 100) / 100
  }
  if (Object.keys(changed).length === 0 && delta === 0) return existing

  const merged = { ...existing, ...changed }
  if (Object.keys(changed).length > 0) {
    const assignments = Object.keys(changed).map((column) => `${column} = @${column}`).join(', ')
    db.prepare(`UPDATE drugs SET ${assignments}, updated_at = @updated_at, sync_status = 'pending' WHERE id = @id`)
      .run({ ...changed, updated_at: createdAt, id: existing.id })
    queue('drug.updated', existing.id, {
      drug_id: existing.id,
      fields: changed,
      updated_by: userId || null,
      updated_at: createdAt,
    }, createdAt)
  }
  if (delta !== 0) {
    const next = recordMovement({ drug: existing, delta, userId, notes, createdAt })
    db.prepare(`UPDATE drugs SET quantity = ?, updated_at = ?, sync_status = 'pending' WHERE id = ?`)
      .run(next, createdAt, existing.id)
    merged.quantity = next
  }
  indexDrug({ ...merged, updated_at: createdAt })
  return getDrug.get(existing.id)
})

// After a sale or stock change reaches the cloud, let the next inventory pull replace the local number
// with the cloud's (which already includes it) -- unless something for that drug is still waiting.
export const settleDrugsAfterSync = (drugIds = []) => {
  const ids = [...new Set(drugIds.filter(Boolean))]
  const waitingSale = db.prepare(`
    SELECT 1 FROM sale_items i JOIN sales s ON s.id = i.sale_id
    WHERE i.drug_id = ? AND s.sync_status <> 'synced' LIMIT 1
  `)
  const waitingStock = db.prepare(`
    SELECT 1 FROM sync_outbox
    WHERE entity_type = 'drugs' AND status <> 'synced'
      AND (entity_id = @id OR payload_json LIKE '%' || @id || '%') LIMIT 1
  `)
  const markSynced = db.prepare(`UPDATE drugs SET sync_status = 'synced' WHERE id = ?`)
  for (const id of ids) {
    if (!waitingSale.get(id) && !waitingStock.get({ id })) markSynced.run(id)
  }
}
