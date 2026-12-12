// @vitest-environment node
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const migration = readFileSync('supabase/migrations/20261212100000_guard_epharmacy_registration_status.sql', 'utf8')
  .replace(/\r\n/g, '\n')
  .replace(/^begin;$/m, '')
  .replace(/^commit;$/m, '')

const ids = {
  org: '00000000-0000-0000-0000-0000000000a1',
  admin: '00000000-0000-0000-0000-000000000001',
  superAdmin: '00000000-0000-0000-0000-000000000002',
  inactiveSuper: '00000000-0000-0000-0000-000000000003',
}

describe('only a platform administrator may change the e-pharmacy registration status', () => {
  const db = new PGlite()
  const asUser = (uid) => db.exec(`select set_config('test.uid', '${uid}', false)`)
  const statusNow = async () => (await db.query('select epharmacy_license_status as s from public.organizations')).rows[0].s
  const setStatus = (status) => db.query('update public.organizations set epharmacy_license_status = $1', [status])

  beforeAll(async () => {
    await db.exec('create role anon; create role authenticated;')
    await db.exec(`
      create schema auth;
      create function auth.uid() returns uuid language sql as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
      create table public.users (id uuid primary key, role text, is_active boolean);
      create table public.organizations (id uuid primary key, name text, epharmacy_enabled boolean default false,
        epharmacy_license_status text not null default 'not_registered');
      insert into public.users values
        ('${ids.admin}', 'admin', true), ('${ids.superAdmin}', 'super_admin', true), ('${ids.inactiveSuper}', 'super_admin', false);
      insert into public.organizations (id, name) values ('${ids.org}', 'Test Pharmacy');
    `)
    await db.exec(migration)
  })
  afterAll(() => db.close())

  it('refuses a pharmacy administrator approving their own pharmacy', async () => {
    await asUser(ids.admin)
    await expect(setStatus('registered')).rejects.toThrow('Only platform administrators')
    expect(await statusNow()).toBe('not_registered')
  })

  it('refuses a deactivated platform administrator', async () => {
    await asUser(ids.inactiveSuper)
    await expect(setStatus('registered')).rejects.toThrow('Only platform administrators')
  })

  it('lets a pharmacy administrator change everything else about their pharmacy', async () => {
    await asUser(ids.admin)
    await db.query("update public.organizations set name = 'Renamed', epharmacy_enabled = true")
    expect((await db.query('select name from public.organizations')).rows[0].name).toBe('Renamed')
    await setStatus('not_registered') // the same value is not a change
  })

  it('lets a platform administrator approve and suspend', async () => {
    await asUser(ids.superAdmin)
    await setStatus('registered')
    expect(await statusNow()).toBe('registered')
    await setStatus('suspended')
    expect(await statusNow()).toBe('suspended')
  })

  it('lets the server functions (no signed-in user) change it', async () => {
    await asUser('')
    await setStatus('pending_review')
    expect(await statusNow()).toBe('pending_review')
  })

  it('stops a pharmacy administrator undoing a suspension', async () => {
    await asUser(ids.superAdmin)
    await setStatus('suspended')
    await asUser(ids.admin)
    await expect(setStatus('registered')).rejects.toThrow('Only platform administrators')
    await expect(setStatus('not_registered')).rejects.toThrow('Only platform administrators')
    expect(await statusNow()).toBe('suspended')
  })

  it('cannot be called by the public', async () => {
    const grants = (await db.query(`
      select grantee from information_schema.routine_privileges
      where routine_name = 'guard_epharmacy_registration_status' and grantee in ('PUBLIC','anon','authenticated')`)).rows
    expect(grants).toEqual([])
  })
})
