import { beforeEach, describe, expect, it, vi } from 'vitest'

const mfa = vi.hoisted(() => ({
  getAuthenticatorAssuranceLevel: vi.fn(),
  listFactors: vi.fn(),
  enroll: vi.fn(),
  unenroll: vi.fn(),
  challengeAndVerify: vi.fn(),
}))
vi.mock('../lib/supabase', () => ({ supabase: { auth: { mfa } } }))

import {
  friendlyTwoStepError,
  getTwoStepStatus,
  isValidTwoStepCode,
  listTwoStepFactors,
  normalizeTwoStepCode,
  removeTwoStepFactor,
  startTwoStepSetup,
  verifyTwoStepCode,
} from './twoStepService'

describe('AUTH-006: two-step sign-in service', () => {
  beforeEach(() => Object.values(mfa).forEach((fn) => fn.mockReset()))

  it('accepts only a 6-digit code and ignores spaces and dashes', () => {
    expect(normalizeTwoStepCode('123 456')).toBe('123456')
    expect(normalizeTwoStepCode('12-34-56-78')).toBe('123456')
    expect(isValidTwoStepCode('123456')).toBe(true)
    expect(isValidTwoStepCode('12345')).toBe(false)
    expect(isValidTwoStepCode('abcdef')).toBe(false)
  })

  it('asks for a code only when two-step is on and this session has not proved it', async () => {
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal2' }, error: null })
    expect(await getTwoStepStatus()).toEqual({ needsCode: true, isOn: true })
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal2', nextLevel: 'aal2' }, error: null })
    expect(await getTwoStepStatus()).toEqual({ needsCode: false, isOn: true })
    mfa.getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null })
    expect(await getTwoStepStatus()).toEqual({ needsCode: false, isOn: false })
  })

  it('lists only finished set-ups', async () => {
    mfa.listFactors.mockResolvedValue({ data: { totp: [{ id: 'a', status: 'verified' }, { id: 'b', status: 'unverified' }] }, error: null })
    expect((await listTwoStepFactors()).map((factor) => factor.id)).toEqual(['a'])
  })

  it('clears half-finished set-ups before starting a new one', async () => {
    mfa.listFactors.mockResolvedValue({ data: { all: [{ id: 'old', factor_type: 'totp', status: 'unverified' }, { id: 'keep', factor_type: 'totp', status: 'verified' }] }, error: null })
    mfa.unenroll.mockResolvedValue({ data: {}, error: null })
    mfa.enroll.mockResolvedValue({ data: { id: 'new', totp: { qr_code: 'data:image/svg+xml;utf8,<svg/>', secret: 'ABCD' } }, error: null })
    expect(await startTwoStepSetup()).toEqual({ factorId: 'new', qrCode: 'data:image/svg+xml;utf8,<svg/>', secret: 'ABCD' })
    expect(mfa.unenroll).toHaveBeenCalledTimes(1)
    expect(mfa.unenroll).toHaveBeenCalledWith({ factorId: 'old' })
  })

  it('does not call the service for a malformed code', async () => {
    await expect(verifyTwoStepCode({ factorId: 'f', code: '12' })).rejects.toThrow('6-digit code')
    await expect(verifyTwoStepCode({ factorId: '', code: '123456' })).rejects.toThrow('not set up')
    expect(mfa.challengeAndVerify).not.toHaveBeenCalled()
  })

  it('verifies a good code and passes on a wrong one', async () => {
    mfa.challengeAndVerify.mockResolvedValueOnce({ data: {}, error: null })
    expect(await verifyTwoStepCode({ factorId: 'f', code: '123 456' })).toBe(true)
    expect(mfa.challengeAndVerify).toHaveBeenCalledWith({ factorId: 'f', code: '123456' })
    mfa.challengeAndVerify.mockResolvedValueOnce({ data: null, error: new Error('Invalid TOTP code entered') })
    await expect(verifyTwoStepCode({ factorId: 'f', code: '000000' })).rejects.toThrow('Invalid')
  })

  it('removes a factor and words errors plainly', async () => {
    mfa.unenroll.mockResolvedValue({ data: {}, error: null })
    expect(await removeTwoStepFactor('f')).toBe(true)
    expect(friendlyTwoStepError(new Error('Invalid TOTP code entered'))).toContain('did not work')
    expect(friendlyTwoStepError(new Error('Too many requests'))).toContain('Too many')
  })
})
