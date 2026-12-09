// @vitest-environment node
// CASHBOOK-001: the database posts cash sales and refunds to the open cashbook day.
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const migration = new URL('../../supabase/migrations/20261210090000_cashbook_posts_cash_sales.sql', import.meta.url)
const org = '00000000-0000-4000-8000-0000000000a1'
const branch = '00000000-0000-4000-8000-0000000000b1'
const cashier = '00000000-0000-4000-8000-0000000000c1'
const session = '00000000-0000-4000-8000-0000000000d1'
const saleId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
let db

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table users (id uuid primary key, role text, branch_id uuid);
    create table sales (
      id uuid primary key, organization_id uuid, branch_id uuid, sale_number text, sold_by uuid,
      sale_date timestamptz default now(), created_at timestamptz default now(),
      payment_method text, payment_status text, net_amount numeric,
      patient_payment_method text, insurance_top_up_payment_method text, insurance_top_up_amount numeric default 0,
      nhis_covered_amount numeric default 0, nhis_top_up_amount numeric default 0, private_non_nhis_amount numeric default 0
    );
    create table cashbook_sessions (
      id uuid primary key, organization_id uuid, branch_id uuid, business_date date,
      expected_cash numeric not null default 0, status text, created_at timestamptz default now(), updated_at timestamptz
    );
    create table cashbook_entries (
      id uuid primary key default gen_random_uuid(), session_id uuid, organization_id uuid, branch_id uuid,
      entry_type text, source_type text, source_id uuid, amount numeric, direction text, description text, created_by uuid
    );
    insert into users values ('${cashier}', 'cashier', '${branch}');
  `)
  await db.exec(await readFile(migration, 'utf8'))
}, 30000)
afterAll(async () => db?.close())

beforeEach(async () => {
  await db.exec(`
    delete from cashbook_entries; delete from sales; delete from cashbook_sessions;
    insert into cashbook_sessions (id, organization_id, branch_id, business_date, status, created_at)
    values ('${session}', '${org}', '${branch}', (now() at time zone 'Africa/Accra')::date, 'open', now() - interval '1 minute');
  `)
})

const sell = (n, fields = {}) => {
  const row = {
    id: saleId(n), organization_id: org, branch_id: branch, sale_number: `SAL-${n}`, sold_by: cashier,
    payment_method: 'cash', payment_status: 'completed', net_amount: 50, ...fields,
  }
  const columns = Object.keys(row)
  return db.query(
    `insert into sales (${columns.join(',')}) values (${columns.map((_, i) => `$${i + 1}`).join(',')})`,
    Object.values(row),
  )
}
const refund = (n) => db.query(`update sales set payment_status = 'refunded' where id = $1`, [saleId(n)])
const entries = async () =>
  (await db.query('select entry_type, direction, amount::float as amount, created_by from cashbook_entries order by entry_type, amount')).rows
const expected = async () =>
  (await db.query('select expected_cash::float as total from cashbook_sessions where id = $1', [session])).rows[0].total

describe('cashbook posting', () => {
  it('records a cashier cash sale and its refund', async () => {
    await sell(1)
    expect(await entries()).toEqual([{ entry_type: 'sale_cash', direction: 'in', amount: 50, created_by: cashier }])
    expect(await expected()).toBe(50)

    await refund(1)
    expect((await entries()).map((entry) => [entry.entry_type, entry.direction])).toEqual([
      ['refund_cash', 'out'],
      ['sale_cash', 'in'],
    ])
    expect(await expected()).toBe(0)
  })

  it('uses the figures the transaction ends with', async () => {
    await db.exec(`begin;
      insert into sales (id, organization_id, branch_id, sale_number, sold_by, payment_method, payment_status, net_amount)
      values ('${saleId(2)}', '${org}', '${branch}', 'SAL-2', '${cashier}', 'cash', 'completed', 0);
      update sales set net_amount = 75 where id = '${saleId(2)}';
      commit;`)
    expect(await expected()).toBe(75)
  })

  it('records only the cash part of insurance and NHIS sales', async () => {
    await sell(3, { payment_method: 'insurance', insurance_top_up_payment_method: 'cash', insurance_top_up_amount: 30 })
    await sell(4, {
      payment_method: 'insurance', patient_payment_method: 'cash', nhis_covered_amount: 10,
      nhis_top_up_amount: 5, private_non_nhis_amount: 7,
    })
    await sell(5, { payment_method: 'insurance', insurance_top_up_payment_method: 'momo', insurance_top_up_amount: 99 })
    await sell(6, { payment_method: 'momo' })
    expect(await expected()).toBe(42)
  })

  it('uses the seller branch when the sale has none', async () => {
    await sell(7, { branch_id: null })
    expect(await expected()).toBe(50)
  })

  it('waits for a pending sale to be paid, and records it once', async () => {
    await sell(8, { payment_status: 'pending' })
    expect(await entries()).toEqual([])
    await db.query(`update sales set payment_status = 'completed' where id = $1`, [saleId(8)])
    await db.query(`update sales set payment_status = 'completed' where id = $1`, [saleId(8)])
    expect(await entries()).toHaveLength(1)
    expect(await expected()).toBe(50)
  })

  it('drops the second copy an older app version would write', async () => {
    await sell(9)
    const copy = await db.query(
      `insert into cashbook_entries (session_id, entry_type, source_type, source_id, amount, direction)
       values ($1, 'sale_cash', 'sale', $2, 50, 'in') returning id`,
      [session, saleId(9)],
    )
    expect(copy.rows).toEqual([])
    expect(await entries()).toHaveLength(1)
  })

  it('records nothing without an open day, or for a sale made before it was opened', async () => {
    await sell(10, { sale_date: new Date(Date.now() - 60 * 60 * 1000).toISOString() })
    await db.exec(`update cashbook_sessions set status = 'closed'`)
    await sell(11)
    expect(await entries()).toEqual([])
    expect(await expected()).toBe(0)
  })

  it('never stops a sale when the cashbook cannot be written', async () => {
    await db.exec(`alter table cashbook_entries add constraint refuse_all check (amount < 0)`)
    try {
      await sell(12)
      expect((await db.query('select count(*)::int as n from sales')).rows[0].n).toBe(1)
      expect(await expected()).toBe(0)
    } finally {
      await db.exec(`alter table cashbook_entries drop constraint refuse_all`)
    }
  })

  it('adds to the running total in one step and says so when it cannot', async () => {
    await db.query('select increment_cashbook_expected($1, 20)', [session])
    await db.query('select increment_cashbook_expected($1, -5)', [session])
    expect(await expected()).toBe(15)
    await expect(db.query('select increment_cashbook_expected($1, 5)', [saleId(99)])).rejects.toThrow('not allowed')
  })
})
