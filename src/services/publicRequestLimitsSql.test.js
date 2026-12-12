// @vitest-environment node
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const migration = readFileSync('supabase/migrations/20261212090000_public_request_limits.sql', 'utf8')
  .replace(/\r\n/g, '\n')
  .replace(/^begin;$/m, '')
  .replace(/^commit;$/m, '')

describe('public request limits migration', () => {
  const db = new PGlite()
  const use = async (bucket, key, max = 3, seconds = 3600) =>
    (await db.query('select public.consume_public_rate_limit($1,$2,$3,$4) as ok', [bucket, key, max, seconds])).rows[0].ok

  beforeAll(async () => {
    await db.exec('create role anon; create role authenticated; create role service_role;')
    await db.exec(migration)
  })
  afterAll(() => db.close())

  it('allows up to the limit and then refuses', async () => {
    expect([await use('b1', 'k1'), await use('b1', 'k1'), await use('b1', 'k1')]).toEqual([true, true, true])
    expect(await use('b1', 'k1')).toBe(false)
    expect(await use('b1', 'k1')).toBe(false)
  })

  it('counts each visitor and each bucket separately', async () => {
    expect(await use('b1', 'other-visitor')).toBe(true)
    expect(await use('b2', 'k1')).toBe(true)
  })

  it('starts counting again in a new time window', async () => {
    await use('b3', 'k', 1)
    expect(await use('b3', 'k', 1)).toBe(false)
    await db.exec("update public.public_request_limits set window_start = window_start - interval '2 hours' where bucket = 'b3'")
    expect(await use('b3', 'k', 1)).toBe(true)
  })

  it('refuses nonsense settings', async () => {
    await expect(use('', 'k')).rejects.toThrow('Invalid rate limit request')
    await expect(use('b', 'k', 0)).rejects.toThrow('Invalid rate limit request')
    await expect(use('b', 'k', 3, 0)).rejects.toThrow('Invalid rate limit request')
  })

  it('is closed to the public and open only to the service role', async () => {
    const grants = (await db.query(`
      select grantee, privilege_type from information_schema.routine_privileges
      where routine_name = 'consume_public_rate_limit' and grantee in ('anon','authenticated','service_role','PUBLIC')`)).rows
    expect(grants.map((row) => row.grantee)).toEqual(['service_role'])
    const table = (await db.query(`select relrowsecurity from pg_class where relname = 'public_request_limits'`)).rows[0]
    expect(table.relrowsecurity).toBe(true)
    const tableGrants = (await db.query(`
      select grantee from information_schema.role_table_grants
      where table_name = 'public_request_limits' and grantee in ('anon','authenticated','PUBLIC')`)).rows
    expect(tableGrants).toEqual([])
  })
})
