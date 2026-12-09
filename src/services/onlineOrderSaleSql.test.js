// @vitest-environment node
// ONLINE-001: delivering a customer order from the online shop records a sale; orders between facilities do not.
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = async (name) =>
  (await readFile(new URL(`../../supabase/migrations/${name}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
const functionText = (sql, name) => {
  const start = sql.search(new RegExp(`create or replace function public\\.${name}\\(`, 'i'))
  return sql.slice(start, sql.indexOf('\n$$;', start) + 4)
}

const SELLER = '00000000-0000-0000-0000-000000000001'
const BUYER = '00000000-0000-0000-0000-000000000002'
const ACTOR = '00000000-0000-0000-0000-000000000003'
const BRANCH = '00000000-0000-0000-0000-0000000000b1'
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
    id uuid primary key, order_number text, channel text, status text, payment_method text, seller_organization_id uuid,
    seller_branch_id uuid, buyer_organization_id uuid, buyer_branch_id uuid, delivered_at timestamptz,
    updated_at timestamptz);
  create table public.epharmacy_order_items (
    id serial, order_id uuid, drug_id uuid, drug_name text, quantity numeric, unit text, unit_price numeric,
    created_at timestamptz default clock_timestamp());
  create table public.stock_movements (
    id serial, drug_id uuid, movement_type text, quantity numeric, previous_quantity numeric, new_quantity numeric,
    reference_id uuid, notes text, created_by uuid, organization_id uuid, branch_id uuid,
    destination_branch_id uuid, created_at timestamptz);
  create table public.sales (
    id uuid primary key default gen_random_uuid(), organization_id uuid, branch_id uuid, sale_number text,
    total_amount numeric, discount numeric, net_amount numeric, payment_method text, payment_status text,
    amount_paid numeric, change_given numeric, notes text, sold_by uuid, sale_date timestamptz);
  create table public.sale_items (
    id uuid primary key default gen_random_uuid(), organization_id uuid, sale_id uuid, drug_id uuid, drug_name text,
    quantity numeric, unit_price numeric, total_price numeric, unit_cost_at_sale numeric, line_cost numeric);
  create sequence sale_seq;
  create function public.generate_sale_number() returns text language sql as $$ select 'SAL-' || nextval('sale_seq') $$;
`

describe('delivering an online order records a sale', () => {
  let db
  const rows = async (query) => (await db.query(query)).rows

  const place = async (channel, payment) => {
    await db.exec(`
      truncate public.drugs, public.epharmacy_orders, public.epharmacy_order_items, public.stock_movements,
        public.sales, public.sale_items;
      insert into public.drugs (id, organization_id, name, expiry_date, quantity, cost_price, status) values
        ('${FIRST}', '${SELLER}', 'Paracetamol', '2099-01-01', 10, 1, 'active'),
        ('${SECOND}', '${SELLER}', 'Amoxicillin', '2099-01-01', 10, 2, 'active');
      insert into public.epharmacy_orders (id, order_number, channel, status, payment_method, seller_organization_id, seller_branch_id, buyer_organization_id)
        values ('${ORDER}', 'EP-1', '${channel}', 'packed', '${payment}', '${SELLER}', '${BRANCH}', ${channel === 'customer' ? 'null' : `'${BUYER}'`});
      insert into public.epharmacy_order_items (order_id, drug_id, drug_name, quantity, unit_price) values
        ('${ORDER}', '${FIRST}', 'Paracetamol', 4, 5),
        ('${ORDER}', '${SECOND}', 'Amoxicillin', 2, 10);
    `)
  }
  const deliver = async (fn = 'complete_customer_epharmacy_order') =>
    (await rows(`select public.${fn}('${ORDER}', '${ACTOR}', '${SELLER}') as result`))[0].result
  const stock = async () => (await rows('select name, quantity::float as q from public.drugs order by name')).map((r) => [r.name, r.q])
  const sales = () => rows('select payment_method, payment_status, total_amount::float as total, net_amount::float as net, branch_id, sold_by, notes from public.sales')

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(schema)
    await db.exec(await read('20260821080000_promote_sale_stock_trigger.sql'))
    await db.exec(functionText(await read('20260528072500_epharmacy_marketplace.sql'), 'complete_epharmacy_order'))
    await db.exec(functionText(await read('20260612123000_customer_epharmacy_portal.sql'), 'complete_customer_epharmacy_order'))
    await db.exec((await read('20261208120000_epharmacy_delivery_all_or_nothing.sql')).replace(/^notify .*$/gm, ''))
    const migration = (await read('20261210100000_online_customer_order_records_sale.sql')).replace(/^notify .*$/gm, '')
    await db.exec(migration)
    await db.exec(migration) // safe to run twice
  }, 30000)
  afterAll(async () => { await db?.close() })

  it.each([
    ['momo', 'momo'], ['account_transfer', 'momo'], ['card', 'card'], ['paystack', 'card'], ['cash_on_delivery', 'cash'],
  ])('records an order paid by %s as a %s sale and takes stock off once', async (paid, saleType) => {
    await place('customer', paid)
    expect(await deliver()).toMatchObject({ success: true, items_completed: 2 })
    expect(await sales()).toEqual([{
      payment_method: saleType, payment_status: 'completed', total: 40, net: 40, branch_id: BRANCH, sold_by: ACTOR, notes: 'Online order EP-1',
    }])
    expect(await stock()).toEqual([['Amoxicillin', 8], ['Paracetamol', 6]])
    expect((await rows('select 1 from public.sale_items')).length).toBe(2)
    expect((await rows("select 1 from public.epharmacy_orders where status = 'delivered'")).length).toBe(1)
  })

  it.each(['credit', 'none'])('records no sale for an order with payment "%s", but still takes stock off', async (paid) => {
    await place('customer', paid)
    expect(await deliver()).toMatchObject({ success: true })
    expect(await sales()).toEqual([])
    expect(await stock()).toEqual([['Amoxicillin', 8], ['Paracetamol', 6]])
  })

  it('changes nothing when one item cannot be delivered', async () => {
    await place('customer', 'momo')
    await db.exec(`update public.drugs set quantity = 1 where id = '${SECOND}'`)
    expect(await deliver()).toEqual({ error: 'Insufficient seller stock for Amoxicillin.' })
    expect(await sales()).toEqual([])
    expect(await stock()).toEqual([['Amoxicillin', 1], ['Paracetamol', 10]])
  })

  it('does not record a sale for an order between facilities', async () => {
    await place('interfacility', 'momo')
    expect(await deliver('complete_epharmacy_order')).toMatchObject({ success: true })
    expect(await sales()).toEqual([])
  })

  it('refuses to run the inner steps directly', async () => {
    const may = (await rows(`select has_function_privilege('authenticated', 'public.complete_customer_epharmacy_order_steps(uuid,uuid,uuid)', 'execute') as ok`))[0].ok
    expect(may).toBe(false)
  })
})
