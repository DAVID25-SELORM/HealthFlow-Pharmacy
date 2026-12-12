import { describe, expect, it } from 'vitest'
import { getPasswordIssue, MIN_PASSWORD_LENGTH } from './passwordRules'
import { getPasswordIssue as edgeGetPasswordIssue } from '../../supabase/functions/_shared/passwordRules.ts'

describe('getPasswordIssue', () => {
  it('accepts a long, uncommon password', () => {
    expect(getPasswordIssue('river-Lantern-4471')).toBe('')
    expect(getPasswordIssue('a'.repeat(9) + 'b')).toBe('')
  })

  it('refuses short passwords, including the old 6 and 8 character ones', () => {
    for (const value of ['', 'abc123', 'abcd1234', 'a'.repeat(MIN_PASSWORD_LENGTH - 1)]) {
      expect(getPasswordIssue(value)).toContain(`at least ${MIN_PASSWORD_LENGTH}`)
    }
  })

  it('refuses one repeated character and common passwords however they are dressed', () => {
    expect(getPasswordIssue('aaaaaaaaaaaa')).toContain('repeated')
    expect(getPasswordIssue('Password123')).toContain('too common')
    expect(getPasswordIssue('1234567890')).toContain('too common')
    expect(getPasswordIssue('HealthFlow 2026')).toContain('too common')
  })

  it('refuses a password built from the persons own email', () => {
    expect(getPasswordIssue('akosua.mensah2026!', { email: 'Akosua.Mensah@example.com' })).toContain('email')
    expect(getPasswordIssue('akosua.mensah2026!', { email: 'someone.else@example.com' })).toBe('')
    expect(getPasswordIssue('abc-river-lantern-44', { email: 'ab@example.com' })).toBe('')
  })

  it('gives the edge functions the same answers', () => {
    const cases = [
      ['', {}], ['short', {}], ['river-Lantern-4471', {}], ['aaaaaaaaaaaa', {}], ['Password123', {}],
      ['HealthFlow 2026', {}], ['akosua.mensah2026!', { email: 'akosua.mensah@example.com' }],
      ['akosua.mensah2026!', { email: 'x@example.com' }], [undefined, {}], [null, { email: undefined }],
    ]
    for (const [value, options] of cases) {
      expect(edgeGetPasswordIssue(value, options)).toBe(getPasswordIssue(value, options))
    }
  })
})
