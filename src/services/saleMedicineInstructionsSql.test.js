// @vitest-environment node
// Runs the real migration in an in-memory Postgres, with stand-ins for the sign-in and for the live sales rules
// (own pharmacy, and own branch for branch staff). All ids are invented.
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = 'supabase/migrations/20261201120000_add_sale_medicine_instructions.sql'
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`
const PHARMACY_A = id(1)
const PHARMACY_B = id(2)
const BRANCH_1 = id(11)
const BRANCH_2 = id(12)
const OWNER_A = id(101)
const BRANCH_SELLER = id(102)
const STAFF_B = id(201)
const SALE_BRANCH_1 = id(1001)
const SALE_BRANCH_2 = id(1002)
const SALE_B = id(2001)
const LINES = JSON.stringify([{ drug_id: id(5001), name: 'Invented Tablets', instructions: { unit: 'tablet', amount: 2, timesPerDay: 3 } }])

let db

const as = async (userId, run) => {
  await db.exec(`select set_config('test.uid', '${userId || ''}', false); set role ${userId ? 'authenticated' : 'anon'};`)
  try {
    return await run()
  } finally {
    await db.exec('reset role')
  }
}

const add = (sale, organization, extra = {}) => db.query(
  `insert into public.sale_medicine_instructions (sale_id, organization_id, lines${extra.createdBy ? ', created_by' : ''})
   values ($1, $2, $3::jsonb${extra.createdBy ? ', $4' : ''})`,
  [sale, organization, extra.lines ?? LINES, ...(extra.createdBy ? [extra.createdBy] : [])],
)

const visible = async () => (await db.query('select sale_id from public.sale_medicine_instructions order by sale_id')).rows.map((row) => row.sale_id)

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    -- Supabase gives new tables to these roles by default, so the migration has to take them back.
    alter default privileges in schema public grant all on tables to anon, authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated;

    create table public.organizations (id uuid primary key);
    create table public.users (id uuid primary key, organization_id uuid not null, branch_id uuid);
    create table public.sales (id uuid primary key, organization_id uuid not null, branch_id uuid, sold_by uuid);
    create function public.user_organization_id() returns uuid language sql stable security definer as
      $$ select organization_id from public.users where id = auth.uid() $$;
    create function public.user_branch_scope() returns uuid language sql stable security definer as
      $$ select branch_id from public.users where id = auth.uid() $$;
    alter table public.sales enable row level security;
    create policy sales_select_same_org on public.sales for select to authenticated
      using (organization_id = public.user_organization_id());
    create policy sales_branch_scope on public.sales as restrictive for all to authenticated
      using (public.user_branch_scope() is null or branch_id is null or branch_id = public.user_branch_scope());

    insert into public.organizations values ('${PHARMACY_A}'), ('${PHARMACY_B}');
    insert into public.users values ('${OWNER_A}', '${PHARMACY_A}', null),
      ('${BRANCH_SELLER}', '${PHARMACY_A}', '${BRANCH_1}'), ('${STAFF_B}', '${PHARMACY_B}', null);
    insert into public.sales values ('${SALE_BRANCH_1}', '${PHARMACY_A}', '${BRANCH_1}', '${BRANCH_SELLER}'),
      ('${SALE_BRANCH_2}', '${PHARMACY_A}', '${BRANCH_2}', '${OWNER_A}'),
      ('${SALE_B}', '${PHARMACY_B}', null, '${STAFF_B}');
  `)
  await db.exec(readFileSync(MIGRATION, 'utf8'))
}, 60000)

afterAll(() => db?.close())

describe('medicine instructions kept with a sale', () => {
  it('can be added by the staff who can see the sale, with their own name on them', async () => {
    await as(BRANCH_SELLER, () => add(SALE_BRANCH_1, PHARMACY_A))
    await as(OWNER_A, () => add(SALE_BRANCH_2, PHARMACY_A))
    await as(STAFF_B, () => add(SALE_B, PHARMACY_B))

    const { rows } = await db.query('select created_by from public.sale_medicine_instructions where sale_id = $1', [SALE_BRANCH_1])
    expect(rows[0].created_by).toBe(BRANCH_SELLER)
  })

  it('shows each person only the sales they can see', async () => {
    expect(await as(OWNER_A, visible)).toEqual([SALE_BRANCH_1, SALE_BRANCH_2])
    expect(await as(BRANCH_SELLER, visible)).toEqual([SALE_BRANCH_1])
    expect(await as(STAFF_B, visible)).toEqual([SALE_B])
  })

  it('cannot be changed or removed, or added a second time', async () => {
    await expect(as(OWNER_A, () => db.query("update public.sale_medicine_instructions set lines = '[1]'"))).rejects.toThrow(/permission denied/)
    await expect(as(OWNER_A, () => db.query('delete from public.sale_medicine_instructions'))).rejects.toThrow(/permission denied/)
    await expect(as(BRANCH_SELLER, () => add(SALE_BRANCH_1, PHARMACY_A))).rejects.toThrow(/duplicate key/)
  })

  it('are closed to anyone not signed in', async () => {
    await expect(as(null, visible)).rejects.toThrow(/permission denied/)
    await expect(as(null, () => add(SALE_B, PHARMACY_B))).rejects.toThrow(/permission denied/)
  })

  it('cannot be attached to another pharmacy, another branch, or under another name', async () => {
    await db.exec('delete from public.sale_medicine_instructions')
    const refused = /row-level security/
    await expect(as(STAFF_B, () => add(SALE_BRANCH_1, PHARMACY_B))).rejects.toThrow(refused)
    await expect(as(STAFF_B, () => add(SALE_BRANCH_1, PHARMACY_A))).rejects.toThrow(refused)
    await expect(as(OWNER_A, () => add(SALE_B, PHARMACY_A))).rejects.toThrow(refused)
    await expect(as(BRANCH_SELLER, () => add(SALE_BRANCH_2, PHARMACY_A))).rejects.toThrow(refused)
    await expect(as(BRANCH_SELLER, () => add(SALE_BRANCH_1, PHARMACY_A, { createdBy: OWNER_A }))).rejects.toThrow(refused)
  })

  it.each([['an empty list', '[]'], ['something that is not a list', '{"a":1}']])('refuses %s', async (_label, lines) => {
    await expect(as(OWNER_A, () => add(SALE_BRANCH_2, PHARMACY_A, { lines }))).rejects.toThrow(/lines_shape/)
  })

  it('go when the sale is removed', async () => {
    await as(OWNER_A, () => add(SALE_BRANCH_2, PHARMACY_A))
    await db.query('delete from public.sales where id = $1', [SALE_BRANCH_2])

    expect(await visible()).toEqual([])
  })
})
