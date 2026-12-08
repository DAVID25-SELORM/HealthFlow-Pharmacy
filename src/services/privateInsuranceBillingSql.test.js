// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const ORG = '00000000-0000-0000-0000-0000000000a1'
const OTHER_ORG = '00000000-0000-0000-0000-0000000000a2'
const ACTOR = '00000000-0000-0000-0000-0000000000b1'
const OUTSIDER = '00000000-0000-0000-0000-0000000000b2'
const C1 = '00000000-0000-0000-0000-0000000000c1'
const C2 = '00000000-0000-0000-0000-0000000000c2'
const C3 = '00000000-0000-0000-0000-0000000000c3'
const C_OTHER_INSURER = '00000000-0000-0000-0000-0000000000c4'
const C_APPROVED_BEFORE = '00000000-0000-0000-0000-0000000000c5'
const C_OTHER_ORG = '00000000-0000-0000-0000-0000000000c6'

const migration = readFileSync('supabase/migrations/20261205090000_private_insurance_billing.sql', 'utf8')

const baseSchema = `
  create role anon; create role authenticated; create role service_role;
  create table organizations(id uuid primary key);
  create table branches(id uuid primary key, organization_id uuid);
  create table users(id uuid primary key, organization_id uuid, is_active boolean);
  create table drugs(id uuid primary key, organization_id uuid, name text);
  create table claims(
    id uuid primary key, organization_id uuid, branch_id uuid, claim_number text unique not null,
    patient_name text not null, insurance_provider text not null, insurance_id text not null,
    service_date date not null, total_amount numeric(10,2) not null,
    claim_status varchar(20) default 'pending' check (claim_status in ('pending','approved','rejected','processing')),
    approval_amount numeric(10,2), rejection_reason text, processed_at timestamptz,
    submitted_at timestamptz default now(), updated_at timestamptz default now());
  create table claim_payments(id serial primary key, claim_id uuid references claims(id), insurer_name text,
    approved_amount numeric, paid_amount numeric, payment_date date, payment_method text, payment_reference text,
    notes text, branch_id uuid, created_by uuid);
  insert into organizations values ('${ORG}'), ('${OTHER_ORG}');
  insert into users values ('${ACTOR}', '${ORG}', true), ('${OUTSIDER}', '${OTHER_ORG}', true);
  insert into claims(id, organization_id, claim_number, patient_name, insurance_provider, insurance_id, service_date, total_amount, claim_status, approval_amount) values
    ('${C1}', '${ORG}', 'CLM-1', 'Ama', 'GLICO Healthcare', 'G1', '2026-11-03', 100, 'pending', null),
    ('${C2}', '${ORG}', 'CLM-2', 'Kofi', 'glico healthcare', 'G2', '2026-11-10', 60, 'pending', null),
    ('${C3}', '${ORG}', 'CLM-3', 'Esi', 'GLICO Healthcare', 'G3', '2026-12-02', 40, 'pending', null),
    ('${C_OTHER_INSURER}', '${ORG}', 'CLM-4', 'Yaw', 'Acacia', 'A1', '2026-11-05', 80, 'pending', null),
    ('${C_APPROVED_BEFORE}', '${ORG}', 'CLM-5', 'Adwoa', 'GLICO Healthcare', 'G5', '2026-10-01', 30, 'approved', 30),
    ('${C_OTHER_ORG}', '${OTHER_ORG}', 'CLM-6', 'Other', 'GLICO Healthcare', 'X', '2026-11-04', 90, 'pending', null);
`

const one = async (db, sql) => (await db.query(sql)).rows[0]
const json = async (db, sql) => Object.values(await one(db, sql))[0]

describe('private insurance billing database steps', () => {
  let db
  beforeEach(async () => {
    db = new PGlite()
    await db.exec(baseSchema)
    await db.exec(migration)
  })
  afterEach(async () => { await db.close() })

  it('puts existing claims in the right billing stage', async () => {
    const rows = (await db.query('select claim_number, billing_stage from claims order by claim_number')).rows
    expect(Object.fromEntries(rows.map((r) => [r.claim_number, r.billing_stage]))).toEqual({
      'CLM-1': 'to_bill', 'CLM-2': 'to_bill', 'CLM-3': 'to_bill', 'CLM-4': 'to_bill', 'CLM-5': 'submitted', 'CLM-6': 'to_bill',
    })
  })

  it('runs the whole journey: bill, submit, respond, pay, close', async () => {
    const created = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)
    expect(created).toMatchObject({ bill_number: 'INS-202611-0001', claim_count: 2 })
    expect(Number(created.total_amount)).toBe(160)
    const billId = created.bill_id

    // Only this insurer's visits in the period from this pharmacy are on the bill.
    const onBill = (await db.query(`select claim_number from claims where bill_id = '${billId}' order by 1`)).rows.map((r) => r.claim_number)
    expect(onBill).toEqual(['CLM-1', 'CLM-2'])

    await expect(db.query(`select record_insurance_bill_response('${ORG}', '${ACTOR}', '${billId}', '[{"claim_id":"${C1}","outcome":"approved","approved_amount":100}]')`))
      .rejects.toThrow(/Submit the bill/)

    await db.query(`select submit_insurance_bill('${ORG}', '${ACTOR}', '${billId}', 'email', 'REF-9', '2026-12-01')`)
    expect(await one(db, `select status, submission_method, submission_reference from insurance_bills where id = '${billId}'`))
      .toEqual({ status: 'submitted', submission_method: 'email', submission_reference: 'REF-9' })
    expect((await db.query(`select distinct billing_stage from claims where bill_id = '${billId}'`)).rows).toEqual([{ billing_stage: 'submitted' }])

    await db.query(`select record_insurance_bill_response('${ORG}', '${ACTOR}', '${billId}',
      '[{"claim_id":"${C1}","outcome":"approved","approved_amount":90},{"claim_id":"${C2}","outcome":"rejected","reason":"Not covered"}]')`)
    expect(await one(db, `select claim_status, approval_amount::float as amount from claims where id = '${C1}'`)).toEqual({ claim_status: 'approved', amount: 90 })
    expect(await one(db, `select claim_status, rejection_reason from claims where id = '${C2}'`)).toEqual({ claim_status: 'rejected', rejection_reason: 'Not covered' })

    await expect(db.query(`select record_insurance_bill_payment('${ORG}', '${ACTOR}', '${billId}', 95, '2026-12-03', 'bank_transfer')`))
      .rejects.toThrow(/more than the approved amount/)

    const part = await json(db, `select record_insurance_bill_payment('${ORG}', '${ACTOR}', '${billId}', 40, '2026-12-03', 'bank_transfer', 'TRX1')`)
    expect(part).toMatchObject({ closed: false })
    expect(Number(part.outstanding)).toBe(50)
    const rest = await json(db, `select record_insurance_bill_payment('${ORG}', '${ACTOR}', '${billId}', 50, '2026-12-04', 'cheque')`)
    expect(rest.closed).toBe(true)
    expect((await one(db, `select status from insurance_bills where id = '${billId}'`)).status).toBe('closed')
    const payments = (await db.query(`select paid_amount::float as paid, insurer_name, payment_reference from claim_payments order by id`)).rows
    expect(payments).toEqual([
      { paid: 40, insurer_name: 'GLICO Healthcare', payment_reference: 'TRX1' },
      { paid: 50, insurer_name: 'GLICO Healthcare', payment_reference: null },
    ])
  })

  it('settles a bill whose visits were all rejected, and reopens a settled bill when an approval changes', async () => {
    const { bill_id: billId } = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)
    await db.query(`select submit_insurance_bill('${ORG}', '${ACTOR}', '${billId}', 'email')`)
    await db.query(`select record_insurance_bill_response('${ORG}', '${ACTOR}', '${billId}',
      '[{"claim_id":"${C1}","outcome":"rejected","reason":"Expired cover"},{"claim_id":"${C2}","outcome":"rejected","reason":"Not covered"}]')`)
    expect((await one(db, `select status from insurance_bills where id = '${billId}'`)).status).toBe('closed')
    await db.query(`select record_insurance_bill_response('${ORG}', '${ACTOR}', '${billId}', '[{"claim_id":"${C1}","outcome":"approved","approved_amount":100}]')`)
    expect((await one(db, `select status from insurance_bills where id = '${billId}'`)).status).toBe('submitted')
  })

  it('never puts a visit on two bills and numbers bills per pharmacy', async () => {
    await db.query(`select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30', array['${C1}']::uuid[])`)
    await expect(db.query(`select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30', array['${C1}']::uuid[])`))
      .rejects.toThrow(/no longer waiting|no served visits/)
    const second = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)
    expect(second.bill_number).toBe('INS-202611-0002')
    expect(second.claim_count).toBe(1)
  })

  it('lets a draft bill be corrected or deleted, but not a submitted one', async () => {
    const { bill_id: billId } = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)
    await db.query(`select remove_claim_from_insurance_bill('${ORG}', '${ACTOR}', '${billId}', '${C2}')`)
    expect(await one(db, `select billing_stage, bill_id from claims where id = '${C2}'`)).toEqual({ billing_stage: 'to_bill', bill_id: null })
    await db.query(`select add_claims_to_insurance_bill('${ORG}', '${ACTOR}', '${billId}', array['${C2}']::uuid[])`)
    await expect(db.query(`select add_claims_to_insurance_bill('${ORG}', '${ACTOR}', '${billId}', array['${C_OTHER_INSURER}']::uuid[])`))
      .rejects.toThrow(/Only this insurer/)
    await expect(db.query(`select add_claims_to_insurance_bill('${ORG}', '${ACTOR}', '${billId}', array['${C3}']::uuid[])`))
      .rejects.toThrow(/Only this insurer/)

    await db.query(`select delete_insurance_bill('${ORG}', '${ACTOR}', '${billId}')`)
    expect((await db.query(`select count(*)::int as n from claims where billing_stage = 'to_bill' and organization_id = '${ORG}'`)).rows[0].n).toBe(4)

    const { bill_id: next } = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)
    await db.query(`select submit_insurance_bill('${ORG}', '${ACTOR}', '${next}', 'printed')`)
    await expect(db.query(`select delete_insurance_bill('${ORG}', '${ACTOR}', '${next}')`)).rejects.toThrow(/cannot be deleted/)
    await expect(db.query(`select remove_claim_from_insurance_bill('${ORG}', '${ACTOR}', '${next}', '${C1}')`)).rejects.toThrow(/draft/)
    await expect(db.query(`select submit_insurance_bill('${ORG}', '${ACTOR}', '${next}', 'printed')`)).rejects.toThrow(/already been submitted/)
  })

  it('keeps each pharmacy to its own claims and bills', async () => {
    await expect(db.query(`select create_insurance_bill('${ORG}', '${OUTSIDER}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`))
      .rejects.toThrow(/Facility membership required/)
    const { bill_id: billId } = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)
    await expect(db.query(`select submit_insurance_bill('${OTHER_ORG}', '${OUTSIDER}', '${billId}', 'email')`)).rejects.toThrow(/not found/)
    expect((await one(db, `select billing_stage from claims where id = '${C_OTHER_ORG}'`)).billing_stage).toBe('to_bill')
  })

  it('refuses NHIS, empty periods and invalid responses', async () => {
    await expect(db.query(`select create_insurance_bill('${ORG}', '${ACTOR}', 'NHIS', '2026-11-01', '2026-11-30')`)).rejects.toThrow(/NHIS module/)
    await expect(db.query(`select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-01-01', '2026-01-31')`)).rejects.toThrow(/no served visits/)
    const { bill_id: billId } = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)
    await db.query(`select submit_insurance_bill('${ORG}', '${ACTOR}', '${billId}', 'portal')`)
    await expect(db.query(`select record_insurance_bill_response('${ORG}', '${ACTOR}', '${billId}', '[{"claim_id":"${C1}","outcome":"approved","approved_amount":150}]')`))
      .rejects.toThrow(/not more than the amount billed/)
    await expect(db.query(`select record_insurance_bill_response('${ORG}', '${ACTOR}', '${billId}', '[{"claim_id":"${C1}","outcome":"rejected","reason":" "}]')`))
      .rejects.toThrow(/reason/)
    await expect(db.query(`select record_insurance_bill_response('${ORG}', '${ACTOR}', '${billId}', '[{"claim_id":"${C3}","outcome":"approved","approved_amount":10}]')`))
      .rejects.toThrow(/not on this bill/)
    // A failed response leaves nothing half-recorded.
    expect((await one(db, `select claim_status from claims where id = '${C1}'`)).claim_status).toBe('pending')
  })

  it('imports an insurer price list, merging or replacing it', async () => {
    await db.query(`insert into insurance_providers(id, organization_id, name, per_visit_limit) values ('00000000-0000-0000-0000-0000000000d1', '${ORG}', 'GLICO Healthcare', 200)`)
    await db.query(`select import_insurance_provider_prices('${ORG}', '${ACTOR}', '00000000-0000-0000-0000-0000000000d1',
      '[{"medicine_name":"Amoxicillin 500mg","price":35},{"medicine_name":"Paracetamol","price":2.5}]')`)
    await db.query(`select import_insurance_provider_prices('${ORG}', '${ACTOR}', '00000000-0000-0000-0000-0000000000d1',
      '[{"medicine_name":" amoxicillin   500MG","price":30}]')`)
    let rows = (await db.query(`select medicine_key, price::float as price from insurance_provider_prices order by 1`)).rows
    expect(rows).toEqual([{ medicine_key: 'amoxicillin 500mg', price: 30 }, { medicine_key: 'paracetamol', price: 2.5 }])
    await db.query(`select import_insurance_provider_prices('${ORG}', '${ACTOR}', '00000000-0000-0000-0000-0000000000d1',
      '[{"medicine_name":"Ibuprofen","price":4}]', true)`)
    rows = (await db.query(`select medicine_key from insurance_provider_prices`)).rows
    expect(rows).toEqual([{ medicine_key: 'ibuprofen' }])
    await expect(db.query(`insert into insurance_providers(organization_id, name) values ('${ORG}', ' glico healthcare')`)).rejects.toThrow()
  })
})

describe('insurer monthly visit limit column', () => {
  it('accepts 1 to 31 visits or none, and rejects anything else', async () => {
    const db = new PGlite()
    await db.exec(baseSchema)
    await db.exec(migration)
    await db.exec('alter table claims add column patient_id uuid')
    await db.exec(readFileSync('supabase/migrations/20261206090000_insurer_monthly_visit_limit.sql', 'utf8'))
    const add = (name, visits) => db.query(
      `insert into insurance_providers(organization_id, name, max_visits_per_month) values ('${ORG}', '${name}', ${visits})`
    )
    await add('Two visits', 2)
    await add('No limit', 'null')
    await expect(add('Zero visits', 0)).rejects.toThrow()
    await expect(add('Too many', 32)).rejects.toThrow()
    const rows = (await db.query('select name, max_visits_per_month from insurance_providers order by name')).rows
    expect(rows).toEqual([
      { name: 'No limit', max_visits_per_month: null },
      { name: 'Two visits', max_visits_per_month: 2 },
    ])
    await db.close()
  })
})

describe('a refunded sale and the billing steps (INS-005)', () => {
  it('drops the claim from the draft bill and never lets it be billed again', async () => {
    const db = new PGlite()
    await db.exec(baseSchema)
    await db.exec(migration)
    await db.exec(`
      alter table claims add column notes text;
      create table sales(id uuid primary key default gen_random_uuid(), organization_id uuid, sale_number text unique, payment_status text);
      insert into sales(organization_id, sale_number, payment_status) values ('${ORG}', 'S-1', 'completed');
      update claims set notes = 'Auto-created from POS sale S-1.' where id = '${C1}';
    `)
    await db.exec(readFileSync('supabase/migrations/20261208110000_refund_cancels_insurance_claim.sql', 'utf8').replace(/^notify .*$/gm, ''))
    const { bill_id: billId } = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)

    await db.exec(`update sales set payment_status = 'refunded' where sale_number = 'S-1'`)

    expect(await one(db, `select claim_status, billing_stage, bill_id from claims where id = '${C1}'`))
      .toEqual({ claim_status: 'cancelled', billing_stage: 'cancelled', bill_id: null })
    expect((await db.query(`select claim_number from claims where bill_id = '${billId}'`)).rows).toEqual([{ claim_number: 'CLM-2' }])
    await expect(db.query(`select add_claims_to_insurance_bill('${ORG}', '${ACTOR}', '${billId}', array['${C1}']::uuid[])`))
      .rejects.toThrow(/Only this insurer/)
    await db.query(`select delete_insurance_bill('${ORG}', '${ACTOR}', '${billId}')`)
    const again = await json(db, `select create_insurance_bill('${ORG}', '${ACTOR}', 'GLICO Healthcare', '2026-11-01', '2026-11-30')`)
    expect(again.claim_count).toBe(1)

    // The billing safeguards survive the new stage.
    await expect(db.exec(`update claims set bill_id = '${again.bill_id}' where id = '${C1}'`)).rejects.toThrow(/claims_billing_stage_check/)
    await expect(db.exec(`update claims set billing_stage = 'to_bill' where bill_id = '${again.bill_id}'`)).rejects.toThrow(/claims_billing_stage_check/)
    await expect(db.exec(`update claims set billing_stage = 'on_bill' where id = '${C3}'`)).rejects.toThrow(/claims_billing_stage_check/)
    await db.close()
  })
})
