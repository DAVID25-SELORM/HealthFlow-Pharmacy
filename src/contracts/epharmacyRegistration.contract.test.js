import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { getNextEpharmacyRegistrationStatus } from '../../supabase/functions/_shared/epharmacyRegistration.ts'

const next = (currentStatus, enabled, credentialsChanged = false) =>
  getNextEpharmacyRegistrationStatus({ currentStatus, enabled, credentialsChanged })

describe('EPHARM-002: a facility asks, a platform administrator approves', () => {
  it('turns a request to be listed into "pending_review", never "registered"', () => {
    expect(next('not_registered', true)).toBe('pending_review')
    expect(next('', true)).toBe('pending_review')
    expect(next('pending_review', true)).toBe('pending_review')
  })

  it('keeps an approved facility approved until its licence details change', () => {
    expect(next('registered', true)).toBe('registered')
    expect(next('registered', false)).toBe('registered')
    expect(next('registered', true, true)).toBe('pending_review')
    expect(next('registered', false, true)).toBe('not_registered')
  })

  it('withdraws a pending request when the facility switches off', () => {
    expect(next('pending_review', false)).toBe('not_registered')
  })

  it('does not let a suspended facility list itself again', () => {
    expect(() => next('suspended', true)).toThrow('suspended')
    expect(next('suspended', false)).toBe('suspended')
  })
})

describe('the server functions', () => {
  const tierAccess = fs.readFileSync('supabase/functions/tier-access/index.ts', 'utf8')
  const tenantSignup = fs.readFileSync('supabase/functions/tenant-signup/index.ts', 'utf8')

  it('no longer let saving the registration form set "registered"', () => {
    const save = tierAccess.slice(tierAccess.indexOf('const saveEpharmacyProfile = async ('), tierAccess.indexOf('const updateEpharmacyListingControls = async ('))
    expect(save).not.toContain("'registered'")
    expect(save).toContain('getNextEpharmacyRegistrationStatus(')
  })

  it('let only a platform administrator review registrations', () => {
    const gate = tenantSignup.slice(tenantSignup.indexOf("action === 'get_tenant_admin_dashboard' ||"), tenantSignup.indexOf("return json({ error: 'Unsupported tenant signup action.'"))
    expect(gate).toContain("action === 'review_epharmacy_registration'")
    expect(gate.indexOf('requireSuperAdmin(')).toBeLessThan(gate.indexOf('reviewEpharmacyRegistration(adminClient'))
    expect(tenantSignup).toContain("approve: { from: ['pending_review', 'suspended'], to: 'registered' }")
  })
})
