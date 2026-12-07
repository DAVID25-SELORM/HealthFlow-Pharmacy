// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const ORG = id(1)
const ADMIN = id(2)
const MAIN = id(3)
const EAST = id(4)
const migration = (name) => readFileSync(`supabase/migrations/${name}.sql`, 'utf8')
let db

const rows = async (sql) => (await db.query(sql)).rows
const atEast = async (name) => (await rows(`select * from drugs where branch_id = '${EAST}' and name = '${name}'`))[0]
const transfer = async (drugId, quantity) => {
  const [{ result }] = await rows(`select create_branch_stock_transfer('${MAIN}', '${EAST}',
    '[{"drug_id":"${drugId}","quantity":"${quantity}"}]') as result`)
  await db.query(`select receive_branch_stock_transfer('${result.transfer_id}')`)
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$ select '${ADMIN}'::uuid $$;
    create function user_organization_id() returns uuid language sql as $$ select '${ORG}'::uuid $$;
    create table organizations (id uuid primary key, can_use_multi_branch boolean, name text);
    create table branches (id uuid primary key default gen_random_uuid(), organization_id uuid, name text, code text,
      phone text, email text, address text, city text, region text, is_main boolean, is_active boolean default true);
    create table users (id uuid primary key, organization_id uuid, branch_id uuid, role text, assigned_roles text[],
      can_adjust_stock boolean, can_manage_inventory boolean, is_active boolean);
    create table drugs (id uuid primary key default gen_random_uuid(), organization_id uuid, branch_id uuid, name text,
      batch_number text, expiry_date date, quantity numeric, unit text, price numeric not null default 0,
      cost_price numeric, supplier text, category text, description text, reorder_level numeric, status text,
      created_by uuid, created_at timestamptz default now(), updated_at timestamptz default now(),
      brand_name text, generic_name text, barcode text, nhis_code text, nhis_price numeric, nhis_unit text,
      is_nhis_listed boolean not null default false, medicine_access_level text, target_stock_level numeric,
      epharmacy_visible boolean not null default false,
      search_name text generated always as (lower(name)) stored,
      unique (organization_id, branch_id, name, batch_number));
    create table stock_movements (drug_id uuid, movement_type text, quantity numeric, previous_quantity numeric,
      new_quantity numeric, reference_id uuid, notes text, created_by uuid, organization_id uuid, branch_id uuid,
      destination_branch_id uuid, created_at timestamptz);
  `)
  await db.exec(migration('20261111090000_branch_stock_transfers'))
  await db.exec(migration('20261207090000_transfer_keeps_medicine_details'))
  await db.exec(`
    insert into organizations values ('${ORG}', true, 'Pharmacy');
    insert into users values ('${ADMIN}', '${ORG}', null, 'admin', '{}', true, true, true);
    insert into branches (id, organization_id, name, is_main)
      values ('${MAIN}', '${ORG}', 'Main', true), ('${EAST}', '${ORG}', 'East', false);
    insert into drugs (id, organization_id, branch_id, name, batch_number, quantity, unit, price, cost_price,
        reorder_level, status, brand_name, generic_name, barcode, nhis_code, nhis_price, nhis_unit, is_nhis_listed,
        medicine_access_level, target_stock_level, epharmacy_visible)
      values
      ('${id(10)}', '${ORG}', '${MAIN}', 'New Med', 'B1', 100, 'tab', 2, 1, 5, 'active', 'Brand', 'Generic', '123',
        'NHIS-1', 1.5, 'tab', true, 'otc', 200, true),
      ('${id(11)}', '${ORG}', '${MAIN}', 'Stocked Med', 'B2', 50, 'tab', 3, 1, 5, 'active', 'Brand 2', 'Generic 2', '456',
        'NHIS-2', 2.5, 'tab', true, 'otc', null, false),
      ('${id(12)}', '${ORG}', '${EAST}', 'Stocked Med', 'B2', 10, 'tab', 9, 4, 8, 'active', null, null, '',
        null, null, null, false, 'otc', null, false),
      ('${id(13)}', '${ORG}', '${MAIN}', 'Priced Med', 'B3', 40, 'tab', 6, 2, 5, 'active', null, null, null,
        'NHIS-OTHER', 5, 'tab', true, 'otc', null, false),
      ('${id(14)}', '${ORG}', '${EAST}', 'Priced Med', 'B3', 1, 'tab', 0, null, null, 'active', null, null, null,
        'NHIS-EAST', 7, 'cap', true, 'otc', null, false);
  `)
}, 30000)
afterAll(async () => { await db?.close() })

it('copies the medicine details when the receiving branch did not stock it', async () => {
  await transfer(id(10), 10)
  const created = await atEast('New Med')
  expect(created.id).not.toBe(id(10))
  expect(created).toMatchObject({
    brand_name: 'Brand', generic_name: 'Generic', barcode: '123', nhis_code: 'NHIS-1', nhis_unit: 'tab',
    is_nhis_listed: true, medicine_access_level: 'otc', batch_number: 'B1', created_by: ADMIN,
  })
  expect([Number(created.quantity), Number(created.price), Number(created.nhis_price)]).toEqual([10, 2, 1.5])
  // branch planning and online listing are the receiving branch's own choice
  expect(created.target_stock_level).toBeNull()
  expect(created.epharmacy_visible).toBe(false)
})

it('keeps the receiving branch prices and fills only missing details', async () => {
  await transfer(id(11), 5)
  const updated = await atEast('Stocked Med')
  expect([Number(updated.quantity), Number(updated.price), Number(updated.cost_price), Number(updated.reorder_level)])
    .toEqual([15, 9, 4, 8])
  expect(updated).toMatchObject({ barcode: '456', generic_name: 'Generic 2', nhis_code: 'NHIS-2', is_nhis_listed: true })
  expect(Number(updated.nhis_price)).toBe(2.5)
})

it('takes the sender price only where the branch has none, and keeps its own NHIS code', async () => {
  await transfer(id(13), 4)
  const updated = await atEast('Priced Med')
  expect([Number(updated.price), Number(updated.cost_price), Number(updated.nhis_price)]).toEqual([6, 2, 7])
  expect(updated).toMatchObject({ nhis_code: 'NHIS-EAST', nhis_unit: 'cap' })
})

it('repairs blank details on earlier transfers without touching prices or stock', async () => {
  await db.exec(`update drugs set barcode = null, nhis_code = null, nhis_price = null, is_nhis_listed = false
    where branch_id = '${EAST}' and name = 'New Med'`)
  const [preview, ...repair] = readFileSync('docs/repair-transferred-medicine-details.sql', 'utf8')
    .split(/(?=-- PART 2)/)
  const listed = (await db.exec(preview)).at(-1).rows.find((row) => row.medicine === 'New Med')
  expect(listed).toMatchObject({ missing_nhis: true, missing_barcode: true })

  await db.exec(repair.join(''))

  const repaired = await atEast('New Med')
  expect(repaired).toMatchObject({ barcode: '123', nhis_code: 'NHIS-1', is_nhis_listed: true })
  expect([Number(repaired.quantity), Number(repaired.price)]).toEqual([10, 2])
})
