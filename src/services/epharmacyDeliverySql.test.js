// @vitest-environment node
// EPHARM-001: delivering an online order happens completely or not at all, and never with expired medicine.
// Runs the real delivery functions and the real migration against stand-in tables.
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const read = async (name) =>
  (await readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n')

const functionText = (sql, name) => {
  const start = sql.search(new RegExp(`create or replace function public\\.${name}\\(`, 'i'))
  return sql.slice(start, sql.indexOf('\n$$;', start) + 4)
}

const SELLER = '00000000-0000-0000-0000-000000000001'
const BUYER = '00000000-0000-0000-0000-000000000002'
const ACTOR = '00000000-0000-0000-0000-000000000003'
const ORDER = '00000000-0000-0000-0000-00000000000a'
const FIRST = '00000000-0000-0000-0000-00000000000b'
const SECOND = '00000000-0000-0000-0000-00000000000c'

const schema = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create table public.drugs (
    id uuid primary key default gen_random_uuid(), organization_id uuid, branch_id uuid, name text, brand_name text,
    generic_name text, batch_number text, expiry_date date, quantity numeric(10,2), unit text, price numeric,
    cost_price numeric, supplier text, category text, description text, reorder_level numeric, status text,
    created_by uuid, updated_at timestamptz default now());
  create table public.epharmacy_orders (
    id uuid primary key, order_number text, channel text, status text, seller_organization_id uuid,
    seller_branch_id uuid, buyer_organization_id uuid, buyer_branch_id uuid, delivered_at timestamptz,
    updated_at timestamptz);
  create table public.epharmacy_order_items (
    id serial, order_id uuid, drug_id uuid, drug_name text, quantity numeric, unit text, unit_price numeric,
    created_at timestamptz default clock_timestamp());
  create table public.stock_movements (
    id serial, drug_id uuid, movement_type text, quantity numeric, previous_quantity numeric, new_quantity numeric,
    reference_id uuid, notes text, created_by uuid, organization_id uuid, branch_id uuid,
    destination_branch_id uuid, created_at timestamptz);
`

const deliveries = [
  ['a customer order', 'customer', 'complete_customer_epharmacy_order'],
  ['an order between facilities', 'interfacility', 'complete_epharmacy_order'],
]

describe.each(deliveries)('delivering %s', (_label, channel, fn) => {
  let db
  let original

  const rows = async (query) => (await db.query(query)).rows
  const place = async ({ firstStock = 10, secondStock = 10, secondExpiry = '2099-01-01' } = {}) => {
    await db.exec(`
      truncate public.drugs, public.epharmacy_orders, public.epharmacy_order_items, public.stock_movements;
      insert into public.drugs (id, organization_id, name, batch_number, expiry_date, quantity, status) values
        ('${FIRST}', '${SELLER}', 'Paracetamol', 'P1', '2099-01-01', ${firstStock}, 'active'),
        ('${SECOND}', '${SELLER}', 'Amoxicillin', 'A1', ${secondExpiry === null ? 'null' : `'${secondExpiry}'`}, ${secondStock}, 'active');
      insert into public.epharmacy_orders (id, order_number, channel, status, seller_organization_id, buyer_organization_id)
        values ('${ORDER}', 'EP-1', '${channel}', 'packed', '${SELLER}', ${channel === 'customer' ? 'null' : `'${BUYER}'`});
      insert into public.epharmacy_order_items (order_id, drug_id, drug_name, quantity) values
        ('${ORDER}', '${FIRST}', 'Paracetamol', 4),
        ('${ORDER}', '${SECOND}', 'Amoxicillin', 4);
    `)
  }
  const deliver = async (org = SELLER) =>
    (await rows(`select public.${fn}('${ORDER}', '${ACTOR}', '${org}') as result`))[0].result
  const state = async () => ({
    first: Number((await rows(`select quantity from public.drugs where id = '${FIRST}'`))[0].quantity),
    status: (await rows(`select status from public.epharmacy_orders where id = '${ORDER}'`))[0].status,
    movements: (await rows('select id from public.stock_movements')).length,
    buyerRows: (await rows(`select id from public.drugs where organization_id = '${BUYER}'`)).length,
  })
  const untouched = { first: 10, status: 'packed', movements: 0, buyerRows: 0 }

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(schema)
    await db.exec(functionText(await read('20260528072500_epharmacy_marketplace.sql'), 'complete_epharmacy_order'))
    await db.exec(functionText(await read('20260612123000_customer_epharmacy_portal.sql'), 'complete_customer_epharmacy_order'))

    await place({ secondStock: 1 })
    original = { result: await deliver(), ...(await state()) }

    const migration = (await read('20261208120000_epharmacy_delivery_all_or_nothing.sql')).replace(/^notify .*$/gm, '')
    await db.exec(migration)
    await db.exec(migration) // safe to run twice
  })

  afterAll(async () => { await db?.close() })
  beforeEach(async () => { await place() })

  it('used to keep part of a failed delivery (the fault being fixed)', () => {
    expect(original.result.error).toMatch(/Insufficient seller stock for Amoxicillin/)
    expect(original).toMatchObject({ first: 6, status: 'packed' })
  })

  it('changes nothing when a later item cannot be delivered', async () => {
    await place({ secondStock: 1 })
    expect(await deliver()).toEqual({ error: 'Insufficient seller stock for Amoxicillin.' })
    expect(await state()).toEqual(untouched)
  })

  it('refuses an order that holds expired medicine', async () => {
    await place({ secondExpiry: '2020-01-01' })
    expect(await deliver()).toEqual({ error: 'Amoxicillin has expired and cannot be delivered.' })
    expect(await state()).toEqual(untouched)
  })

  it.each([['on its expiry date', 'today'], ['with no expiry date', null]])('still delivers medicine %s', async (_case, expiry) => {
    const day = expiry === 'today' ? (await rows('select current_date::text as day'))[0].day : expiry
    await place({ secondExpiry: day })
    expect(await deliver()).toMatchObject({ success: true, items_completed: 2 })
    expect(await state()).toMatchObject({ first: 6, status: 'delivered' })
  })

  it('tells another facility nothing about the stock', async () => {
    await place({ secondExpiry: '2020-01-01' })
    expect((await deliver(BUYER)).error).toMatch(/Only the seller facility/)
    expect(await state()).toEqual(untouched)
  })

  it('can only be run by the server, and only through the wrapper', async () => {
    const may = async (role, name) =>
      (await rows(`select has_function_privilege('${role}', 'public.${name}(uuid,uuid,uuid)', 'execute') as ok`))[0].ok
    expect(await may('service_role', fn)).toBe(true)
    expect(await may('authenticated', fn)).toBe(false)
    expect(await may('anon', fn)).toBe(false)
    expect(await may('service_role', `${fn}_steps`)).toBe(false)
    expect(await may('authenticated', `${fn}_steps`)).toBe(false)
  })
})
