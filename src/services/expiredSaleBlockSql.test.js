// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const CASHIER = id(1)
let db
let next = 100

const sell = async (drugId, saleDate = 'now()', user = CASHIER) => {
  const saleId = id((next += 1))
  await db.exec(`select set_config('test.uid', '${user}', false)`)
  await db.exec(`insert into sales (id, sale_date) values ('${saleId}', ${saleDate})`)
  await db.query(`insert into sale_items (sale_id, drug_id) values ('${saleId}', '${drugId}')`)
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table drugs (id uuid primary key, name text, expiry_date date);
    create table sales (id uuid primary key, sale_date timestamptz);
    create table sale_items (sale_id uuid, drug_id uuid);
    insert into drugs values ('${id(10)}', 'Old Syrup', current_date - 1), ('${id(11)}', 'Last Day', current_date),
      ('${id(12)}', 'No Date', null);
  `)
  await db.exec(readFileSync('supabase/migrations/20261207120000_block_expired_medicine_sales.sql', 'utf8'))
}, 30000)
afterAll(async () => { await db?.close() })

it('refuses an expired medicine at the till, with the reason', async () => {
  await expect(sell(id(10))).rejects.toThrow(/Old Syrup expired on .* cannot be sold/)
})

it('allows the expiry date itself and medicines with no expiry date', async () => {
  await expect(sell(id(11))).resolves.toBeUndefined()
  await expect(sell(id(12))).resolves.toBeUndefined()
})

it('accepts a sale taken before expiry but recorded later', async () => {
  await expect(sell(id(10), "now() - interval '3 days'")).resolves.toBeUndefined()
})

it('does not let a future sale date get round the block', async () => {
  await expect(sell(id(11), "now() + interval '3 days'")).resolves.toBeUndefined()
  await expect(sell(id(10), "now() + interval '3 days'")).rejects.toThrow(/cannot be sold/)
})

it('does not refuse an upload from the offline server, which has no signed-in user', async () => {
  await expect(sell(id(10), 'now()', '')).resolves.toBeUndefined()
})
