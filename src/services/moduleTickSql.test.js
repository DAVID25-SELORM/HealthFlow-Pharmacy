// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'

const migration = new URL('../../supabase/migrations/20261209092000_enforce_module_ticks.sql', import.meta.url)
const staff = '00000000-0000-4000-8000-000000000001'
const owner = '00000000-0000-4000-8000-000000000002'
let db

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table users (id uuid, role text);
    create table organizations (id int, can_use_purchases boolean, can_use_accounting boolean);
    create table purchases (organization_id int);
    create table expenses (organization_id int);
    create table cashbook_sessions (organization_id int);
    insert into users values ('${staff}', 'admin'), ('${owner}', 'super_admin');
    insert into organizations values (1, true, true), (2, false, null);
  `)
  await db.exec(await readFile(migration, 'utf8'))
}, 30000)
afterAll(async () => db?.close())

const insertAs = (uid, table, org) => db.exec(`set test.uid = '${uid}'; insert into ${table} values (${org})`)

it('refuses new records for a module that is not turned on', async () => {
  await expect(insertAs(staff, 'purchases', 2)).rejects.toThrow('Purchases is not turned on')
  await expect(insertAs(staff, 'expenses', 2)).rejects.toThrow('Accounting is not turned on')
  await expect(insertAs(staff, 'cashbook_sessions', 2)).rejects.toThrow('Accounting is not turned on')
})

it('allows a facility with the module, a super admin and server processes', async () => {
  await insertAs(staff, 'purchases', 1)
  await insertAs(staff, 'expenses', 1)
  await insertAs(owner, 'purchases', 2)
  await insertAs('', 'purchases', 2)
  expect((await db.query('select count(*)::int as n from purchases')).rows[0].n).toBe(3)
})
