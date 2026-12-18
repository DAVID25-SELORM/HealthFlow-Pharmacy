import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const tierAccess = fs.readFileSync('supabase/functions/tier-access/index.ts', 'utf8')
const migration = fs.readFileSync('supabase/migrations/20261218180000_private_facility_name_in_refill_alerts.sql', 'utf8')
const between = (text, start, end) => text.slice(text.indexOf(start), text.indexOf(end))

describe('NHIS-013: pharmacy name privacy in refill alerts', () => {
  it('adds one additive column that is off by default', () => {
    expect(migration).toMatch(/add column if not exists hide_facility_name_in_refill_alerts boolean not null default false/)
    expect(migration).not.toMatch(/drop table|delete from|truncate/i)
  })

  it('hides the name when either the serving or the viewing pharmacy has it on, and changes only the label', () => {
    expect(migration).toContain('not public.nhis_facility_name_private(%1$s.organization_id)')
    expect(migration).toContain('not public.nhis_facility_name_private(p_current_organization_id)')
    expect(migration).toContain("'Another participating HealthFlow facility'")
    expect(migration).toContain('check_nhis_active_medication_overlap')
    expect(migration).toContain('get_nhis_patient_active_medications')
    // The helper is not callable by browsers, and the patch aborts when the live text is not as expected.
    expect(migration).toMatch(/revoke all on function public\.nhis_facility_name_private\(uuid\) from public, anon, authenticated/)
    expect(migration).toContain('raise exception')
  })

  it('lets only an admin or pharmacist change it, and nothing else on the NHIA settings', () => {
    const action = between(tierAccess, 'const setFacilityNamePrivacy = async (', '// One pharmacy-wide switch: export NHIS')
    expect(action).toContain("['pharmacist']")
    expect(action).toContain('hide_facility_name_in_refill_alerts')
    expect(action).not.toMatch(/api_key|api_secret|password|credential/i)
    expect(action).toContain('nhia.facility_name_privacy.changed')
    expect(tierAccess).toContain("action === 'set_facility_name_privacy'")
  })

  it('does not reset the setting when the main NHIA form is saved, and returns it when loaded', () => {
    const save = between(tierAccess, 'const saveNhiaApiSettings = async (', 'const removeNhiaApiCredentials = async (')
    expect(save).not.toContain('hide_facility_name_in_refill_alerts')
    expect(tierAccess).toContain('hideFacilityNameInRefillAlerts: row.hide_facility_name_in_refill_alerts === true')
  })
})
