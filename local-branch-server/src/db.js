import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { config } from './config.js'

const schemaPath = new URL('./schema.sql', import.meta.url)

// ✅ SQLITE CORRUPTION FIX START
const timestampForFile = () => {
  const value = new Date()
  const pad = (part) => String(part).padStart(2, '0')
  return [
    value.getFullYear(),
    pad(value.getMonth() + 1),
    pad(value.getDate()),
    '-',
    pad(value.getHours()),
    pad(value.getMinutes()),
    pad(value.getSeconds()),
  ].join('')
}

const ensureDatabaseDirectory = () => {
  fs.mkdirSync(path.dirname(config.sqlitePath), { recursive: true })
}

const applyHardeningPragmas = (database) => {
  database.pragma('journal_mode = WAL')
  database.pragma('synchronous = NORMAL')
  database.pragma('foreign_keys = ON')
  database.pragma('busy_timeout = 5000')
  database.pragma('temp_store = MEMORY')
}

const runIntegrityCheck = (database) => {
  const result = database.prepare('PRAGMA integrity_check').pluck().get()
  if (result !== 'ok') {
    throw new Error(`SQLite integrity_check failed: ${result}`)
  }
}

const renameIfExists = (source, destination) => {
  if (fs.existsSync(source)) {
    fs.renameSync(source, destination)
  }
}

const quarantineCorruptDatabase = () => {
  const parsed = path.parse(config.sqlitePath)
  const suffix = timestampForFile()
  const corruptPath = path.join(parsed.dir, `${parsed.name}-corrupt-${suffix}${parsed.ext}`)

  renameIfExists(config.sqlitePath, corruptPath)
  renameIfExists(`${config.sqlitePath}-wal`, `${corruptPath}-wal`)
  renameIfExists(`${config.sqlitePath}-shm`, `${corruptPath}-shm`)

  console.error(
    `SQLite database was corrupt and has been preserved as ${corruptPath}. A fresh database will be created.`
  )
}

const isRecoverableDatabaseError = (error) => {
  const message = String(error?.message || '').toLowerCase()
  return (
    error?.code === 'SQLITE_CORRUPT' ||
    message.includes('database disk image is malformed') ||
    message.includes('integrity_check failed')
  )
}

const initializeSchema = (database) => {
  database.exec(fs.readFileSync(schemaPath, 'utf8'))
}

const openDatabase = () => {
  ensureDatabaseDirectory()
  const database = new Database(config.sqlitePath)
  try {
    applyHardeningPragmas(database)
    runIntegrityCheck(database)
    initializeSchema(database)
    return database
  } catch (error) {
    try {
      database.close()
    } catch {
      // Ignore close errors while bubbling the startup failure.
    }
    throw error
  }
}

const openHealthyDatabase = () => {
  try {
    return openDatabase()
  } catch (error) {
    if (!isRecoverableDatabaseError(error)) {
      throw error
    }

    console.error('SQLite startup health check failed:', error)
    try {
      const failedDatabase = new Database(config.sqlitePath)
      failedDatabase.close()
    } catch {
      // Ignore close errors while recovering a malformed database.
    }
    quarantineCorruptDatabase()
    const database = openDatabase()
    console.error(`SQLite recovery complete. Fresh database created at ${config.sqlitePath}.`)
    return database
  }
}

export const db = openHealthyDatabase()

const getBranchMetaStatement = db.prepare('SELECT value FROM branch_meta WHERE key = ?')
const setBranchMetaStatement = db.prepare(`
  INSERT INTO branch_meta (key, value, updated_at)
  VALUES (?, ?, ?)
  ON CONFLICT(key) DO UPDATE SET
    value = excluded.value,
    updated_at = excluded.updated_at
`)

export const getBranchMeta = (key, fallback = null) =>
  getBranchMetaStatement.get(String(key || ''))?.value ?? fallback

export const setBranchMeta = (key, value) => {
  setBranchMetaStatement.run(String(key || ''), String(value ?? ''), new Date().toISOString())
  return value
}

export const backupDatabase = (label = 'backup') => {
  const backupDir = path.join(path.dirname(config.sqlitePath), 'backups')
  fs.mkdirSync(backupDir, { recursive: true })
  const parsed = path.parse(config.sqlitePath)
  const backupPath = path.join(
    backupDir,
    `${parsed.name}-${label}-${timestampForFile()}${parsed.ext}`
  )
  db.pragma('wal_checkpoint(FULL)')
  fs.copyFileSync(config.sqlitePath, backupPath)
  return {
    fileName: path.basename(backupPath),
    createdAt: new Date().toISOString(),
  }
}

const fileInfo = (filePath) => {
  if (!fs.existsSync(filePath)) {
    return { exists: false, sizeBytes: 0, modifiedAt: null }
  }

  const stats = fs.statSync(filePath)
  return {
    exists: true,
    sizeBytes: stats.size,
    modifiedAt: stats.mtime.toISOString(),
  }
}

const listBackups = () => {
  const backupDir = path.join(path.dirname(config.sqlitePath), 'backups')
  if (!fs.existsSync(backupDir)) {
    return []
  }

  return fs
    .readdirSync(backupDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.includes('.partial'))
    .map((entry) => {
      const backupPath = path.join(backupDir, entry.name)
      return {
        name: entry.name,
        ...fileInfo(backupPath),
      }
    })
    .sort((left, right) => String(right.modifiedAt || '').localeCompare(String(left.modifiedAt || '')))
}

export const getDatabaseStatus = () => {
  const integrity = db.prepare('PRAGMA integrity_check').pluck().get()
  const pageCount = Number(db.prepare('PRAGMA page_count').pluck().get() || 0)
  const pageSize = Number(db.prepare('PRAGMA page_size').pluck().get() || 0)
  const freeListCount = Number(db.prepare('PRAGMA freelist_count').pluck().get() || 0)
  const journalMode = db.pragma('journal_mode', { simple: true })
  const foreignKeys = db.pragma('foreign_keys', { simple: true })
  const backups = listBackups()

  return {
    ok: integrity === 'ok',
    integrity,
    journalMode,
    foreignKeysEnabled: Number(foreignKeys) === 1,
    pageCount,
    pageSize,
    freeListCount,
    estimatedSizeBytes: pageCount * pageSize,
    database: fileInfo(config.sqlitePath),
    wal: fileInfo(`${config.sqlitePath}-wal`),
    shm: fileInfo(`${config.sqlitePath}-shm`),
    backupCount: backups.length,
    latestBackups: backups.slice(0, 5),
  }
}

export const closeDatabase = () => {
  if (db.open) {
    db.close()
  }
}
// ✅ SQLITE CORRUPTION FIX END

const ensureColumn = (table, column, definition) => {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
  if (!columns.some((row) => row.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
}

// Take a safety copy once, before the first start on a version that adds shift syncing. VACUUM INTO lets SQLite
// write the copy itself: copying the open database file by hand can drop SQLite's locks on Linux and lose writes.
const needsShiftSyncUpgrade = !db.prepare('PRAGMA table_info(local_pos_sessions)').all()
  .some((column) => column.name === 'sync_status')
const holdsPharmacyData = () => db.prepare(
  'SELECT EXISTS(SELECT 1 FROM sales) OR EXISTS(SELECT 1 FROM drugs) AS found'
).get().found === 1
if (needsShiftSyncUpgrade && holdsPharmacyData()) {
  try {
    const backupDir = path.join(path.dirname(config.sqlitePath), 'backups')
    fs.mkdirSync(backupDir, { recursive: true })
    const parsed = path.parse(config.sqlitePath)
    const target = path.join(backupDir, `${parsed.name}-before-shift-sync-upgrade-${timestampForFile()}${parsed.ext}`)
    db.prepare('VACUUM INTO ?').run(target)
  } catch (error) {
    console.error('Could not take the pre-upgrade backup:', error?.message || error)
  }
}
ensureColumn('local_pos_sessions', 'sync_status', "TEXT NOT NULL DEFAULT 'pending'")
ensureColumn('local_pos_sessions', 'synced_at', 'TEXT')
ensureColumn('local_pos_sessions', 'last_sync_error', 'TEXT')
ensureColumn('local_pos_sessions', 'closed_by', 'TEXT')
ensureColumn('local_pos_sessions', 'updated_at', 'TEXT')
ensureColumn('drugs', 'brand_name', 'TEXT')
// OFFLINE-STOCK: the cloud snapshot sends these; without them offline shows no supplier and different low-stock results.
ensureColumn('drugs', 'supplier', 'TEXT')
ensureColumn('drugs', 'category', 'TEXT')
ensureColumn('drugs', 'description', 'TEXT')
ensureColumn('drugs', 'reorder_level', 'REAL')
ensureColumn('drugs', 'status', 'TEXT')
// SALES-001: how to take the medicine, as entered at the till (JSON).
ensureColumn('sale_items', 'instructions', 'TEXT')
ensureColumn('drugs', 'generic_name', 'TEXT')
ensureColumn('drugs', 'barcode', 'TEXT')
ensureColumn('drugs', 'nhis_unit', 'TEXT')
// ✅ NHIS PHARMACY LEVEL PATCH START
ensureColumn('drugs', 'medicine_access_level', 'TEXT')
ensureColumn('drugs', 'required_pharmacy_level', 'TEXT')
// ✅ NHIS PHARMACY LEVEL PATCH END
db.exec('CREATE INDEX IF NOT EXISTS idx_drugs_barcode ON drugs(barcode)')
ensureColumn('patients', 'surname', 'TEXT')
ensureColumn('patients', 'other_names', 'TEXT')
ensureColumn('patients', 'nhis_member_no', 'TEXT')
ensureColumn('patients', 'nhis_hin', 'TEXT')
ensureColumn('patients', 'member_no', 'TEXT')
ensureColumn('patients', 'hin', 'TEXT')
ensureColumn('users', 'assigned_roles_json', "TEXT NOT NULL DEFAULT '[]'")
ensureColumn('users', 'organization_id', 'TEXT')
ensureColumn('users', 'branch_id', 'TEXT')
ensureColumn('users', 'permissions_json', "TEXT NOT NULL DEFAULT '{}'")
ensureColumn('users', 'offline_access_enabled', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('users', 'offline_pin_salt', 'TEXT')
ensureColumn('users', 'offline_pin_hash', 'TEXT')
ensureColumn('users', 'offline_pin_updated_at', 'TEXT')
ensureColumn('users', 'offline_failed_attempts', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('users', 'offline_locked_until', 'TEXT')
// Offline sign-in with the person's normal password (a salted scrypt verifier, never the password itself).
ensureColumn('users', 'offline_password_salt', 'TEXT')
ensureColumn('users', 'offline_password_hash', 'TEXT')
ensureColumn('users', 'offline_password_updated_at', 'TEXT')
// Set when an administrator switches a person's offline access off, so password sign-in stays off for them.
ensureColumn('users', 'offline_access_revoked', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('sync_outbox', 'last_error_code', 'TEXT')
ensureColumn('sync_outbox', 'failure_category', 'TEXT')
ensureColumn('sync_outbox', 'last_error_at', 'TEXT')
ensureColumn('sync_outbox', 'next_retry_at', 'TEXT')
ensureColumn('sync_outbox', 'manual_intervention_required', 'INTEGER NOT NULL DEFAULT 0')
db.exec('CREATE INDEX IF NOT EXISTS idx_sync_outbox_retry ON sync_outbox(status, next_retry_at, created_at)')
db.exec('CREATE INDEX IF NOT EXISTS idx_patients_name ON patients(full_name)')
db.exec('CREATE INDEX IF NOT EXISTS idx_patients_updated ON patients(updated_at)')
db.exec('CREATE INDEX IF NOT EXISTS idx_patients_insurance_id ON patients(insurance_id)')
db.exec(`
  CREATE TABLE IF NOT EXISTS patient_search_tokens (
    patient_id TEXT NOT NULL,
    token TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (patient_id, token)
  )
`)
db.exec('CREATE INDEX IF NOT EXISTS idx_patient_search_tokens_token ON patient_search_tokens(token)')
db.exec('CREATE INDEX IF NOT EXISTS idx_patient_search_tokens_patient ON patient_search_tokens(patient_id)')
ensureColumn('drugs', 'sale_on_return', 'INTEGER NOT NULL DEFAULT 0')
ensureColumn('sales', 'payment_status', "TEXT NOT NULL DEFAULT 'completed'")
ensureColumn('sales', 'amount_paid', 'REAL')
ensureColumn('sales', 'change_given', 'REAL')
ensureColumn('sales', 'insurance_covered_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sales', 'insurance_top_up_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sales', 'insurance_top_up_payment_method', 'TEXT')
ensureColumn('sales', 'nhis_covered_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sales', 'nhis_top_up_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sales', 'private_non_nhis_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sales', 'nhis_policy_adjustment_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sales', 'nhis_top_up_policy', 'TEXT')
ensureColumn('sales', 'patient_payment_method', 'TEXT')
ensureColumn('sale_items', 'nhis_settlement', 'TEXT')
ensureColumn('sale_items', 'nhis_covered_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sale_items', 'patient_top_up_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sale_items', 'private_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('sale_items', 'policy_adjustment_amount', 'REAL NOT NULL DEFAULT 0')
ensureColumn('nhia_settings', 'nhis_member_digits', 'INTEGER NOT NULL DEFAULT 8')
ensureColumn('nhia_settings', 'ghana_card_digits', 'INTEGER NOT NULL DEFAULT 10')
ensureColumn('nhia_settings', 'cc_code_endpoint_path', 'TEXT')
ensureColumn('nhia_settings', 'scheme_name', "TEXT NOT NULL DEFAULT 'National Health Insurance'")
ensureColumn('nhia_settings', 'provider_type_description', 'TEXT')
ensureColumn('nhia_settings', 'provider_class_level', 'TEXT')
ensureColumn('nhia_settings', 'hpn', 'TEXT')
ensureColumn('nhia_settings', 'hp_code', 'TEXT')
// ✅ NHIA CONFIG PATCH START
ensureColumn('nhia_settings', 'facility_type', 'TEXT')
ensureColumn('nhia_settings', 'pharmacy_facility_level', 'TEXT')
ensureColumn('nhia_settings', 'provider_level_code', 'TEXT')
ensureColumn('nhia_settings', 'credential_code', 'TEXT')
ensureColumn('nhia_settings', 'license_number', 'TEXT')
ensureColumn('nhia_settings', 'accreditation_expiry_date', 'TEXT')
// ✅ NHIA API ARCHITECTURE PATCH START
ensureColumn('nhia_settings', 'integration_mode', "TEXT NOT NULL DEFAULT 'claimit_export'")
ensureColumn('nhia_settings', 'connection_profile', "TEXT NOT NULL DEFAULT 'local_server'")
ensureColumn('nhia_settings', 'validation_mode', "TEXT NOT NULL DEFAULT 'validate_before_submit'")
ensureColumn('nhia_settings', 'claim_control_mode', "TEXT NOT NULL DEFAULT 'manual'")
ensureColumn('nhia_settings', 'sandbox_base_url', 'TEXT')
ensureColumn('nhia_settings', 'production_base_url', 'TEXT')
ensureColumn('nhia_settings', 'claim_validation_endpoint_path', 'TEXT')
ensureColumn('nhia_settings', 'cc_endpoint_path', 'TEXT')
ensureColumn('nhia_settings', 'claim_status_endpoint_path', 'TEXT')
ensureColumn('nhia_settings', 'member_lookup_endpoint_path', 'TEXT')
// ✅ NHIA API ARCHITECTURE PATCH END
// ✅ NHIA CONFIG PATCH END
// ✅ NHIS PHARMACY LEVEL PATCH START
ensureColumn('nhia_settings', 'pharmacy_level', 'TEXT')
// ✅ NHIS PHARMACY LEVEL PATCH END
ensureColumn('nhia_settings', 'claims_officer_name', 'TEXT')
ensureColumn('nhia_settings', 'admission_payment_option', "TEXT NOT NULL DEFAULT 'nhis_pays_admission'")
ensureColumn('nhia_settings', 'claimit_validation_enabled', 'INTEGER NOT NULL DEFAULT 1')
ensureColumn('nhia_settings', 'claims_officer_signature_url', 'TEXT')
const ensureNhiaConfigurationColumn = (column, definition) => ensureColumn('nhia_configuration', column, definition)
;[
  ['organization_id', 'TEXT'],
  ['branch_id', 'TEXT'],
  ['mode', "TEXT NOT NULL DEFAULT 'OFFLINE_LOCAL'"],
  ['provider_id', 'TEXT'],
  ['facility_code', 'TEXT'],
  ['provider_number', 'TEXT'],
  ['hpn', 'TEXT'],
  ['hp_code', 'TEXT'],
  ['facility_type', 'TEXT'],
  ['pharmacy_facility_level', 'TEXT'],
  ['provider_level_code', 'TEXT'],
  ['credential_code', 'TEXT'],
  ['license_number', 'TEXT'],
  ['accreditation_expiry_date', 'TEXT'],
  ['integration_mode', "TEXT NOT NULL DEFAULT 'claimit_export'"],
  ['connection_profile', "TEXT NOT NULL DEFAULT 'local_server'"],
  ['validation_mode', "TEXT NOT NULL DEFAULT 'validate_before_submit'"],
  ['claim_control_mode', "TEXT NOT NULL DEFAULT 'manual'"],
  ['sandbox_base_url', 'TEXT'],
  ['production_base_url', 'TEXT'],
  ['scheme_name', "TEXT NOT NULL DEFAULT 'National Health Insurance'"],
  ['provider_type_description', 'TEXT'],
  ['provider_class_level', 'TEXT'],
  ['pharmacy_level', 'TEXT'],
  ['claims_officer_name', 'TEXT'],
  ['admission_payment_option', "TEXT NOT NULL DEFAULT 'nhis_pays_admission'"],
  ['claimit_validation_enabled', 'INTEGER NOT NULL DEFAULT 1'],
  ['claims_officer_signature_url', 'TEXT'],
  ['submitter_id', 'TEXT'],
  ['api_base_url', 'TEXT'],
  ['api_key_encrypted', 'TEXT'],
  ['api_secret_encrypted', 'TEXT'],
  ['has_api_key', 'INTEGER NOT NULL DEFAULT 0'],
  ['has_api_secret', 'INTEGER NOT NULL DEFAULT 0'],
  ['api_key_header_name', 'TEXT'],
  ['api_secret_header_name', 'TEXT'],
  ['api_key_header_prefix', 'TEXT'],
  ['username', 'TEXT'],
  ['password_encrypted', 'TEXT'],
  ['token_endpoint_path', 'TEXT'],
  ['claim_endpoint_path', 'TEXT'],
  ['claim_submit_endpoint', 'TEXT'],
  ['claim_validation_endpoint_path', 'TEXT'],
  ['cc_endpoint_path', 'TEXT'],
  ['cc_code_endpoint_path', 'TEXT'],
  ['claim_status_endpoint_path', 'TEXT'],
  ['claim_status_endpoint', 'TEXT'],
  ['member_lookup_endpoint_path', 'TEXT'],
  ['member_lookup_endpoint', 'TEXT'],
  ['direct_api_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['credential_mode', "TEXT NOT NULL DEFAULT 'claimit_token'"],
  ['nhis_member_digits', 'INTEGER NOT NULL DEFAULT 8'],
  ['ghana_card_digits', 'INTEGER NOT NULL DEFAULT 10'],
  ['export_format', "TEXT NOT NULL DEFAULT 'json'"],
  ['max_retry_attempts', 'INTEGER NOT NULL DEFAULT 3'],
  ['is_active', 'INTEGER NOT NULL DEFAULT 1'],
  ['created_at', 'TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP'],
  ['updated_at', 'TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP'],
  ['updated_by', 'TEXT'],
].forEach(([column, definition]) => ensureNhiaConfigurationColumn(column, definition))
db.exec(`
  INSERT OR IGNORE INTO nhia_configuration (
    id, organization_id, branch_id, facility_code, provider_number,
    hpn, hp_code, provider_id, facility_type, pharmacy_facility_level, provider_level_code, credential_code,
    license_number, accreditation_expiry_date, integration_mode, connection_profile,
    validation_mode, claim_control_mode, sandbox_base_url, production_base_url,
    scheme_name, provider_type_description, provider_class_level, pharmacy_level,
    claims_officer_name, admission_payment_option, claimit_validation_enabled,
    claims_officer_signature_url, submitter_id, api_base_url, claim_endpoint_path,
    claim_submit_endpoint, claim_validation_endpoint_path, cc_endpoint_path, cc_code_endpoint_path,
    claim_status_endpoint_path, claim_status_endpoint, member_lookup_endpoint_path,
    member_lookup_endpoint, direct_api_enabled, credential_mode,
    nhis_member_digits, ghana_card_digits, export_format, max_retry_attempts,
    is_active, created_at, updated_at
  )
  SELECT
    id, organization_id, branch_id, facility_code, provider_number,
    hpn, hp_code, provider_number, facility_type, pharmacy_facility_level, provider_level_code, credential_code,
    license_number, accreditation_expiry_date, integration_mode, connection_profile,
    validation_mode, claim_control_mode, sandbox_base_url, production_base_url,
    scheme_name, provider_type_description, provider_class_level, pharmacy_level,
    claims_officer_name, admission_payment_option, claimit_validation_enabled,
    claims_officer_signature_url, submitter_id, api_base_url, claim_endpoint_path,
    claim_endpoint_path, claim_validation_endpoint_path, cc_endpoint_path, cc_code_endpoint_path,
    claim_status_endpoint_path, claim_status_endpoint_path, member_lookup_endpoint_path,
    member_lookup_endpoint_path, direct_api_enabled, credential_mode,
    nhis_member_digits, ghana_card_digits, export_format, max_retry_attempts,
    is_active, created_at, updated_at
  FROM nhia_settings
`)
db.exec(`
  UPDATE nhia_configuration
  SET
    scheme_name = COALESCE(NULLIF(scheme_name, ''), 'National Health Insurance'),
    api_base_url = COALESCE(NULLIF(api_base_url, ''), 'https://elig.nhia.gov.gh:5000'),
    production_base_url = COALESCE(NULLIF(production_base_url, ''), 'http://localhost:31719/json-api'),
    member_lookup_endpoint_path = COALESCE(NULLIF(member_lookup_endpoint_path, ''), NULLIF(member_lookup_endpoint, ''), '/api/hmis/genCCC'),
    member_lookup_endpoint = COALESCE(NULLIF(member_lookup_endpoint, ''), NULLIF(member_lookup_endpoint_path, ''), '/api/hmis/genCCC'),
    claim_endpoint_path = COALESCE(NULLIF(claim_endpoint_path, ''), NULLIF(claim_submit_endpoint, ''), '/claims'),
    claim_submit_endpoint = COALESCE(NULLIF(claim_submit_endpoint, ''), NULLIF(claim_endpoint_path, ''), '/claims'),
    integration_mode = COALESCE(NULLIF(integration_mode, ''), 'claimit_assisted'),
    connection_profile = COALESCE(NULLIF(connection_profile, ''), 'local_server'),
    validation_mode = COALESCE(NULLIF(validation_mode, ''), 'validate_before_submit'),
    claim_control_mode = COALESCE(NULLIF(claim_control_mode, ''), 'manual'),
    credential_mode = COALESCE(NULLIF(credential_mode, ''), 'claimit_token'),
    api_key_header_name = COALESCE(NULLIF(api_key_header_name, ''), 'x-nhia-apikey'),
    api_secret_header_name = COALESCE(NULLIF(api_secret_header_name, ''), 'x-nhia-apisecret'),
    facility_type = COALESCE(NULLIF(facility_type, ''), 'Pharmacy'),
    pharmacy_facility_level = CASE
      WHEN facility_type = 'Hospital' THEN NULL
      ELSE COALESCE(NULLIF(pharmacy_facility_level, ''), NULLIF(pharmacy_level, ''), 'P1')
    END,
    admission_payment_option = COALESCE(NULLIF(admission_payment_option, ''), 'nhis_pays_admission'),
    claimit_validation_enabled = COALESCE(claimit_validation_enabled, 1),
    direct_api_enabled = COALESCE(direct_api_enabled, 0),
    export_format = COALESCE(NULLIF(export_format, ''), 'json'),
    nhis_member_digits = COALESCE(nhis_member_digits, 8),
    ghana_card_digits = COALESCE(ghana_card_digits, 10),
    max_retry_attempts = COALESCE(max_retry_attempts, 3),
    is_active = COALESCE(is_active, 1),
    updated_at = CURRENT_TIMESTAMP
`)
ensureColumn('nhia_claims', 'cc_code', 'TEXT')
ensureColumn('nhia_claims', 'card_type', 'TEXT')
ensureColumn('nhia_claims', 'nhia_auth_id', 'TEXT')
ensureColumn('nhia_claims', 'nhia_auth_type', 'TEXT')
ensureColumn('nhia_claims', 'nhia_new_ccc_status', 'TEXT')
ensureColumn('nhia_claims', 'nhia_otac', 'TEXT')
ensureColumn('nhia_claims', 'nhia_attendance_date', 'TEXT')
ensureColumn('nhia_claims', 'nhia_attendance_verification_status', 'TEXT')
ensureColumn('nhia_claims', 'nhia_attendance_verification_source', 'TEXT')
ensureColumn('nhia_claims', 'diagnosis', 'TEXT')
ensureColumn('nhia_claims', 'diagnosis_details_json', "TEXT NOT NULL DEFAULT '[]'")
ensureColumn('nhia_claims', 'unserved_medicines_note', 'TEXT')
ensureColumn('nhia_claims', 'encounter_outcome', 'TEXT')
ensureColumn('nhia_claims', 'no_medicine_reason', 'TEXT')
ensureColumn('nhia_claims', 'no_lab_reason', 'TEXT')
ensureColumn('nhia_claims', 'no_procedure_reason', 'TEXT')
ensureColumn('nhia_claims', 'external_prescription_status', 'TEXT')
ensureColumn('nhia_claim_batches', 'cc_code', 'TEXT')
ensureColumn('nhia_claim_batches', 'cc_status', 'TEXT')

export const nowIso = () => new Date().toISOString()

export const createId = () => crypto.randomUUID()

db.exec(`
  DELETE FROM sync_outbox
  WHERE event_type = 'nhia_config.updated'
    AND entity_type = 'nhia_configuration'
    AND status IN ('pending', 'failed')
    AND (
      entity_id = 'claim-bridge-env'
      OR payload_json LIKE '%claim-bridge-env%'
    )
`)

export const parseJson = (value, fallback = null) => {
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

export const json = (value) => JSON.stringify(value ?? null)

ensureColumn('nhia_claims', 'ccc_attendance_request_id', 'TEXT')
