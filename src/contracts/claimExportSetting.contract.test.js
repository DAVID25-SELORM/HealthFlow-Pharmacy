import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const tierAccess = fs.readFileSync('supabase/functions/tier-access/index.ts', 'utf8')
const migration = fs.readFileSync(
  'supabase/migrations/20261215090000_claim_export_without_prescription_attachments.sql',
  'utf8'
)

const between = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end))

describe('NHIS-012: export claims without prescription files', () => {
  it('adds one additive column that is off by default', () => {
    expect(migration).toMatch(/add column if not exists export_without_prescription_attachments boolean not null default false/)
    expect(migration).not.toMatch(/drop |delete |truncate |update public\./i)
  })

  it('lets only an admin or pharmacist change it, and nothing else on the NHIA settings', () => {
    const action = between(tierAccess, 'const setClaimExportSetting = async (', 'const saveNhiaApiSettings = async (')
    expect(action).toContain("['pharmacist']")
    expect(action).toContain('export_without_prescription_attachments')
    expect(action).not.toMatch(/api_key|api_secret|password|credential/i)
    expect(action).toContain('nhia.claim_export_setting.changed')
    expect(tierAccess).toContain("action === 'set_claim_export_setting'")
  })

  it('does not reset the setting when the main NHIA form is saved', () => {
    const save = between(tierAccess, 'const saveNhiaApiSettings = async (', 'const removeNhiaApiCredentials = async (')
    expect(save).not.toContain('export_without_prescription_attachments')
  })

  it('returns the setting when NHIA settings are loaded', () => {
    expect(tierAccess).toContain('exportWithoutPrescriptionAttachments: row.export_without_prescription_attachments === true')
  })
})
