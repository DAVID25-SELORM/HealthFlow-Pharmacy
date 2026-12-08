// @vitest-environment node
// CLAIM refund rule: a refunded sale's insurance claim is cancelled, or marked if already with the insurer.
// Runs the real migration against stand-in tables.
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const migrationUrl = new URL('../../supabase/migrations/20261208110000_refund_cancels_insurance_claim.sql', import.meta.url)

const ORG = '00000000-0000-0000-0000-000000000001'
const OTHER = '00000000-0000-0000-0000-000000000002'

describe('refunding an insurance sale', () => {
  let db

  const rows = async (query) => (await db.query(query)).rows
  const sale = async (number, status = 'completed', org = ORG) =>
    (await rows(`insert into public.sales (organization_id, sale_number, payment_status)
                 values ('${org}', '${number}', '${status}') returning id`))[0].id
  const claim = async (name, saleNumber, extra = {}) => {
    const { org = ORG, stage = 'to_bill', status = 'pending', bill = null, notes } = extra
    await db.query(
      `insert into public.claims (id, organization_id, notes, claim_status, billing_stage, bill_id)
       values ($1, $2, $3, $4, $5, $6)`,
      [name, org, notes ?? `Auto-created from POS sale ${saleNumber}.\nSale total: GHS 10.00`, status, stage, bill],
    )
  }
  const read = async (name) =>
    (await rows(`select claim_status, billing_stage, bill_id, sale_id, sale_refunded_at from public.claims where id = '${name}'`))[0]
  const refund = (id) => db.exec(`update public.sales set payment_status = 'refunded' where id = '${id}'`)

  beforeAll(async () => {
    const migration = (await readFile(migrationUrl, 'utf8')).replace(/^notify .*$/gm, '')
    db = new PGlite()
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin;
      create table public.sales (id uuid primary key default gen_random_uuid(), organization_id uuid, sale_number text unique, payment_status text);
      create table public.insurance_bills (id int primary key, status text);
      create table public.claims (
        id text primary key, organization_id uuid, notes text,
        claim_status varchar(20) default 'pending' check (claim_status in ('pending', 'approved', 'rejected', 'processing')),
        bill_id int references public.insurance_bills(id),
        billing_stage text not null default 'to_bill'
          constraint claims_billing_stage_check check (billing_stage in ('to_bill', 'on_bill', 'submitted')),
        updated_at timestamptz
      );
      insert into public.insurance_bills values (1, 'draft'), (2, 'submitted');
      insert into public.sales (organization_id, sale_number, payment_status) values ('${ORG}', 'OLD-1', 'refunded');
      insert into public.claims (id, organization_id, notes) values
        ('old-refunded', '${ORG}', 'Auto-created from POS sale OLD-1.'),
        ('typed-by-hand', '${ORG}', 'Visit on Monday');
    `)
    await db.exec(migration)
  })

  afterAll(async () => { await db?.close() })

  it('applies the rule to claims that already existed', async () => {
    expect(await read('old-refunded')).toMatchObject({ claim_status: 'cancelled', billing_stage: 'cancelled' })
    expect(await read('typed-by-hand')).toMatchObject({ claim_status: 'pending', sale_id: null, sale_refunded_at: null })
  })

  it('cancels a claim not yet billed and leaves other claims alone', async () => {
    const refunded = await sale('S-1')
    await sale('S-10')
    await claim('unbilled', 'S-1')
    await claim('neighbour', 'S-10')
    expect(await read('unbilled')).toMatchObject({ sale_id: refunded, claim_status: 'pending' })

    await refund(refunded)

    expect(await read('unbilled')).toMatchObject({ claim_status: 'cancelled', billing_stage: 'cancelled' })
    expect((await read('unbilled')).sale_refunded_at).not.toBeNull()
    expect(await read('neighbour')).toMatchObject({ claim_status: 'pending', billing_stage: 'to_bill', sale_refunded_at: null })
  })

  it('takes a claim off a draft bill before cancelling it', async () => {
    const id = await sale('S-2')
    await claim('on-draft', 'S-2', { stage: 'on_bill', bill: 1 })
    await refund(id)
    expect(await read('on-draft')).toMatchObject({ claim_status: 'cancelled', billing_stage: 'cancelled', bill_id: null })
  })

  it('keeps a claim already with the insurer and only marks it', async () => {
    const id = await sale('S-3')
    await claim('sent', 'S-3', { stage: 'submitted', bill: 2 })
    await claim('paid-for', 'S-3', { stage: 'submitted', status: 'approved', bill: 2 })
    await refund(id)
    expect(await read('sent')).toMatchObject({ claim_status: 'pending', billing_stage: 'submitted', bill_id: 2 })
    expect(await read('paid-for')).toMatchObject({ claim_status: 'approved', billing_stage: 'submitted', bill_id: 2 })
    expect((await read('sent')).sale_refunded_at).not.toBeNull()
    expect((await read('paid-for')).sale_refunded_at).not.toBeNull()
  })

  it('cancels a claim that arrives after its sale was refunded', async () => {
    await sale('S-4', 'refunded')
    await claim('late', 'S-4')
    expect(await read('late')).toMatchObject({ claim_status: 'cancelled', billing_stage: 'cancelled' })
  })

  it('links the claim an offline sale creates, and never another facility\'s sale', async () => {
    const mine = await sale('S-5')
    await sale('S-6', 'refunded', OTHER)
    await claim('queued', '', { notes: 'Auto-created from POS sale S-5.\nOffline reference: OFF-9' })
    await claim('foreign', 'S-6')
    expect(await read('queued')).toMatchObject({ sale_id: mine })
    expect(await read('foreign')).toMatchObject({ sale_id: null, claim_status: 'pending' })
  })
})

describe('a claim synced from an offline branch computer', () => {
  it('carries the cloud sale number in the note the database reads', async () => {
    const source = (await readFile(new URL('../../local-branch-server/src/supabaseSync.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
    const body = source.match(/const withCloudSaleReference = [\s\S]*?\n}\n/)[0]
    const build = (saleNumber) => new Function('findSyncedSaleNumber', `${body}; return withCloudSaleReference`)(
      { get: () => ({ remote_sale_number: saleNumber }) },
    )
    const payload = { notes: 'Auto-created from local branch POS sale.\nSale total: GHS 10.00' }

    expect(build('S-77')(payload, 'local-1').notes).toBe('Auto-created from POS sale S-77.\nSale total: GHS 10.00')
    // The sale has not reached the cloud, or there is no sale: the claim goes up unchanged.
    expect(build(null)(payload, 'local-1')).toBe(payload)
    expect(build('S-77')(payload, null)).toBe(payload)
    expect(source).toContain('claim_payload: withCloudSaleReference(payload.claim_payload, payload.linked_local_sale_id)')
  })
})
