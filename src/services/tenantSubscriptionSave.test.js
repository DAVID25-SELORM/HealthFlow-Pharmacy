// @vitest-environment node
// BILLING: what Tenant Admin saves about a facility's subscription is really saved.
// Part 1 runs the real server update code; part 2 runs the real database guard.
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const edgeUrl = new URL('../../supabase/functions/tenant-signup/index.ts', import.meta.url)
const migrationUrl = new URL('../../supabase/migrations/20261208100000_subscription_guard_allows_server.sql', import.meta.url)
const originalUrl = new URL('../../supabase/migrations/20260918090000_subscription_lifecycle_and_role_access.sql', import.meta.url)

describe('the server saving a facility', () => {
  let updateTenantOrganization

  beforeAll(async () => {
    const source = (await readFile(edgeUrl, 'utf8')).replace(/\r\n/g, '\n')
    const between = (from, to) => source.slice(source.indexOf(from), source.indexOf(to))
    const code = stripTypeScriptTypes([
      between('const USERS_PER_PAGE', 'const getFunctionEnv'),
      'const syncPharmacySettingsFromOrganization = async () => {}',
      'const getOrganizationBySubdomain = async () => null',
      between('const updateTenantOrganization', 'const checkSubdomain'),
    ].join('\n'), { mode: 'transform' })
    updateTenantOrganization = new Function(`${code}\nreturn updateTenantOrganization`)()
  })

  const save = async (organization, existing = {}) => {
    const current = {
      id: 'o1', organization_type: 'pharmacy', status: 'active', subscription_tier: 'pro',
      trial_ends_at: null, subscription_ends_at: null, ...existing,
    }
    let written
    const client = {
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: current, error: null }) }) }),
        update: (payload) => {
          written = payload
          return { eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { ...current, ...payload }, error: null }) }) }) }
        },
      }),
    }
    await updateTenantOrganization(client, { orgId: 'o1', organization })
    return written
  }

  it('keeps the trial and subscription end dates it is given', async () => {
    const written = await save({ trialEndsAt: '2027-01-15T00:00:00.000Z', subscriptionEndsAt: '2027-06-30T00:00:00.000Z' })

    expect(written.trial_ends_at).toBe('2027-01-15T00:00:00.000Z')
    expect(written.subscription_ends_at).toBe('2027-06-30T00:00:00.000Z')
  })

  it('leaves dates alone when they are not sent', async () => {
    const written = await save({ status: 'suspended' }, { subscription_ends_at: '2027-06-30T00:00:00.000Z' })

    expect(Object.keys(written).sort()).toEqual(['status', 'updated_at'])
  })

  it('accepts a move to trial that comes with an end date', async () => {
    const written = await save({ status: 'trial', trialEndsAt: '2027-01-15T00:00:00.000Z' })

    expect(written).toMatchObject({ status: 'trial', trial_ends_at: '2027-01-15T00:00:00.000Z' })
  })
})

describe('the subscription guard in the database', () => {
  const ADMIN = '00000000-0000-0000-0000-00000000000a'
  const STAFF = '00000000-0000-0000-0000-00000000000b'
  let db

  beforeAll(async () => {
    const original = await readFile(originalUrl, 'utf8')
    const trigger = original.slice(
      original.indexOf('drop trigger if exists guard_subscription_metadata'),
      original.indexOf('do $$ begin'),
    )
    const guard = original.slice(
      original.indexOf('create or replace function public.guard_subscription_metadata'),
      original.indexOf('drop trigger if exists guard_subscription_metadata'),
    )
    db = new PGlite()
    await db.exec(`
      create schema auth;
      create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
      create function auth.role() returns text language sql as $$ select nullif(current_setting('test.role', true), '') $$;
      create table public.users (id uuid primary key, role text, is_active boolean);
      create table public.organizations (
        id int primary key, name text, billing_status text, plan_code text, subscription_tier text,
        trial_ends_at timestamptz, subscription_ends_at timestamptz, manual_grace_until timestamptz,
        subscription_grace_days int, subscription_restricted_at timestamptz, subscription_suspended_at timestamptz,
        last_payment_at timestamptz, next_payment_due_at timestamptz, billing_notes text);
      insert into public.users values ('${ADMIN}', 'super_admin', true), ('${STAFF}', 'admin', true);
      insert into public.organizations (id, name, subscription_tier) values (1, 'Test', 'basic');
    `)
    await db.exec(guard)
    await db.exec(trigger)
    await db.exec(await readFile(migrationUrl, 'utf8'))
  })

  beforeEach(async () => {
    await db.exec("select set_config('test.role', 'service_role', false); update public.organizations set subscription_tier = 'basic'")
  })

  afterAll(async () => { await db?.close() })

  const changeTierAs = async (role, uid = '') => {
    await db.query("select set_config('test.role', $1, false), set_config('test.uid', $2, false)", [role, uid])
    await db.exec("update public.organizations set subscription_tier = 'pro' where id = 1")
  }

  it('accepts the server and a platform administrator', async () => {
    await expect(changeTierAs('service_role')).resolves.toBeUndefined()
    await db.exec("update public.organizations set subscription_tier = 'basic'")
    await expect(changeTierAs('authenticated', ADMIN)).resolves.toBeUndefined()
  })

  it('still refuses a facility administrator, a signed-out caller and a caller with no identity', async () => {
    await expect(changeTierAs('authenticated', STAFF)).rejects.toMatchObject({ code: '42501' })
    await expect(changeTierAs('anon')).rejects.toMatchObject({ code: '42501' })
    await expect(changeTierAs('')).rejects.toMatchObject({ code: '42501' })
  })
})
