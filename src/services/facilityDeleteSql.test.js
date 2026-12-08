// @vitest-environment node
// TENANT-002: deleting a facility removes everything or nothing.
// Runs the real migration against stand-in tables with the same kind of links as production.
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const migrationUrl = new URL('../../supabase/migrations/20261208090000_delete_facility_all_or_nothing.sql', import.meta.url)
const edgeUrl = new URL('../../supabase/functions/tenant-signup/index.ts', import.meta.url)

const ORG = '00000000-0000-0000-0000-000000000001'
const OTHER = '00000000-0000-0000-0000-000000000002'

describe('deleting a facility', () => {
  let db

  beforeAll(async () => {
    const migration = (await readFile(migrationUrl, 'utf8')).replace(/^notify .*$/gm, '')
    db = new PGlite()
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin;
      create table public.organizations (id uuid primary key);
      create table public.branches (id int primary key, organization_id uuid references public.organizations(id));
      create table public.drugs (id int primary key, organization_id uuid references public.organizations(id));
      create table public.sales (id int primary key, organization_id uuid references public.organizations(id));
      create table public.patients (id int primary key, organization_id uuid references public.organizations(id));
      -- Not in the deletion list, and refuses to let its facility go.
      create table public.platform_billing_plans (organization_id uuid primary key references public.organizations(id));
    `)
    await db.exec(migration)
  })

  beforeEach(async () => {
    await db.exec(`
      delete from public.platform_billing_plans; delete from public.sales; delete from public.patients;
      delete from public.drugs; delete from public.branches; delete from public.organizations;
      insert into public.organizations values ('${ORG}'), ('${OTHER}');
      insert into public.branches values (1, '${ORG}'), (2, '${OTHER}');
      insert into public.drugs values (1, '${ORG}'), (2, '${OTHER}');
      insert into public.sales values (1, '${ORG}'), (2, '${OTHER}');
      insert into public.patients values (1, '${ORG}'), (2, '${OTHER}');
    `)
  })

  afterAll(async () => { await db?.close() })

  const rowsFor = async (organizationId) => (await db.query(
    `select (select count(*) from public.organizations where id = $1)::int as organizations,
            (select count(*) from public.branches where organization_id = $1)::int as branches,
            (select count(*) from public.drugs where organization_id = $1)::int as drugs,
            (select count(*) from public.sales where organization_id = $1)::int as sales,
            (select count(*) from public.patients where organization_id = $1)::int as patients`,
    [organizationId],
  )).rows[0]

  const whole = { organizations: 1, branches: 1, drugs: 1, sales: 1, patients: 1 }
  const gone = { organizations: 0, branches: 0, drugs: 0, sales: 0, patients: 0 }
  const remove = (organizationId) => db.query('select public.delete_facility_records($1)', [organizationId])

  it('keeps every record when anything refuses the deletion', async () => {
    await db.exec(`insert into public.platform_billing_plans values ('${ORG}')`)

    await expect(remove(ORG)).rejects.toMatchObject({ code: '23503' })

    expect(await rowsFor(ORG)).toEqual(whole)
  })

  it('removes the facility and its records, and no other facility', async () => {
    await remove(ORG)

    expect(await rowsFor(ORG)).toEqual(gone)
    expect(await rowsFor(OTHER)).toEqual(whole)
  })

  it('refuses a facility that does not exist, or no facility at all', async () => {
    await expect(remove('00000000-0000-0000-0000-000000000009')).rejects.toThrow('Organization not found.')
    await expect(remove(null)).rejects.toThrow('Organization id is required.')
    expect(await rowsFor(ORG)).toEqual(whole)
  })

  it('can only be run by the server', async () => {
    const can = async (role) => (await db.query(
      "select has_function_privilege($1, 'public.delete_facility_records(uuid)', 'execute') as ok",
      [role],
    )).rows[0].ok

    expect(await can('anon')).toBe(false)
    expect(await can('authenticated')).toBe(false)
    expect(await can('service_role')).toBe(true)
  })

  it('is the only way the server deletes a facility', async () => {
    const source = await readFile(edgeUrl, 'utf8')
    const deleteTenant = source.slice(source.indexOf('const deleteTenant'), source.indexOf('const updateTenantOrganization'))

    expect(deleteTenant).toContain("rpc('delete_facility_records'")
    expect(deleteTenant).not.toContain('.delete().eq(')
    expect(deleteTenant).not.toContain(".from('organizations')\n    .delete()")
    expect(deleteTenant.indexOf('delete_facility_records')).toBeLessThan(deleteTenant.indexOf('auth.admin.deleteUser'))
  })
})
