import fs from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { getClientAddress, isWithinRateLimit } from '../../supabase/functions/_shared/rateLimit.ts'

const read = (path) => fs.readFileSync(path, 'utf8')

describe('public request limits in the edge functions', () => {
  it('limit the public sign-up actions before any work is done', () => {
    const source = read('supabase/functions/tenant-signup/index.ts')
    const publicBlock = source.slice(source.indexOf("action === 'check_subdomain' || action === 'register_signup'"))
    expect(publicBlock.indexOf("'check_subdomain', visitor")).toBeGreaterThan(-1)
    expect(publicBlock.indexOf("'register_signup_visitor'")).toBeLessThan(publicBlock.indexOf('registerSignup(adminClient, payload)'))
    expect(publicBlock).toContain("'register_signup_email'")
  })

  it('limit customer profile saves and orders per account', () => {
    const source = read('supabase/functions/customer-epharmacy/index.ts')
    expect(source).toContain("'epharmacy_create_order', customer.id")
    expect(source).toContain("'epharmacy_save_profile', customer.id")
  })

  it('refuse a short, common or email-based admin password on the server', () => {
    expect(read('supabase/functions/tenant-signup/index.ts')).toContain('getPasswordIssue(adminPassword, { email: adminEmail })')
    expect(read('supabase/functions/staff-admin/index.ts')).toContain('getPasswordIssue(value)')
  })
})

describe('rate limit helper', () => {
  const clientReturning = (result) => ({ rpc: vi.fn().mockResolvedValue(result) })

  it('allows or refuses as the database says, sending only a hash', async () => {
    const allowed = clientReturning({ data: true, error: null })
    expect(await isWithinRateLimit(allowed, 'b', 'Person@Example.com', 3, 60)).toBe(true)
    const args = allowed.rpc.mock.calls[0][1]
    expect(args.p_key_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(args)).not.toContain('example.com')
    expect(await isWithinRateLimit(clientReturning({ data: false, error: null }), 'b', 'k', 3, 60)).toBe(false)
  })

  it('treats upper and lower case keys as the same visitor', async () => {
    const client = clientReturning({ data: true, error: null })
    await isWithinRateLimit(client, 'b', 'ABC', 1, 1)
    await isWithinRateLimit(client, 'b', 'abc', 1, 1)
    expect(client.rpc.mock.calls[0][1].p_key_hash).toBe(client.rpc.mock.calls[1][1].p_key_hash)
  })

  it('does not share one allowance between visitors whose address is unknown', async () => {
    const client = clientReturning({ data: false, error: null })
    expect(await isWithinRateLimit(client, 'b', 'unknown', 1, 1)).toBe(true)
    expect(client.rpc).not.toHaveBeenCalled()
  })

  it('lets the request through when the limiter is unavailable', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await isWithinRateLimit(clientReturning({ data: null, error: { message: 'missing function' } }), 'b', 'k', 1, 1)).toBe(true)
    expect(await isWithinRateLimit({ rpc: () => { throw new Error('down') } }, 'b', 'k', 1, 1)).toBe(true)
    quiet.mockRestore()
  })

  it('uses the first forwarded address', () => {
    const request = (headers) => new Request('https://example.com', { headers })
    expect(getClientAddress(request({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' }))).toBe('1.2.3.4')
    expect(getClientAddress(request({ 'cf-connecting-ip': '5.6.7.8', 'x-forwarded-for': '1.2.3.4' }))).toBe('5.6.7.8')
    expect(getClientAddress(request({}))).toBe('unknown')
  })
})
