// @vitest-environment node
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = (name) => readFileSync(`supabase/migrations/${name}`, 'utf8').replace(/\r\n/g, '\n')
const previous = read('20260912170000_enforce_nhis_ccc_transitions.sql')
const start = previous.indexOf('create or replace function public.serve_nhis_claim_direct(')
const serveFunction = previous.slice(start, previous.indexOf('\n$$;', start) + 4)
const migration = read('20261211100000_pharmacists_serve_nhis_claims_directly.sql')

const org = '00000000-0000-0000-0000-0000000000a1'
const otherOrg = '00000000-0000-0000-0000-0000000000a2'
const staff = {
  pharmacist: '00000000-0000-0000-0000-000000000001',
  assistant: '00000000-0000-0000-0000-000000000002',
  outsider: '00000000-0000-0000-0000-000000000003',
}
const claim = '00000000-0000-0000-0000-0000000000c1'

describe('pharmacists serving NHIS claims directly', () => {
  const db = new PGlite()
  const serveAs = async (actor) => {
    await db.exec(`select set_config('test.uid', '${actor}', false)`)
    return db.query(`select public.serve_nhis_claim_direct('${claim}') as result`)
  }

  beforeAll(async () => {
    await db.exec(`
      create schema auth;
      create function auth.uid() returns uuid language sql as $f$ select nullif(current_setting('test.uid', true), '')::uuid $f$;
      create table public.users (id uuid primary key, organization_id uuid, role text, assigned_roles text[]);
      create table public.nhis_claims (id uuid primary key, organization_id uuid, claim_number text, ccc_no text,
        status text, serving_status text, serving_reviewed_by uuid, serving_reviewed_at timestamptz,
        direct_served_by uuid, direct_served_at timestamptz, total_amount numeric, updated_at timestamptz);
      create table public.nhis_claim_medicines (id serial primary key, claim_id uuid, prescribed_qty numeric,
        dispensed_qty numeric, served_qty numeric, serving_status text, served_at timestamptz, unit_price numeric,
        total_amount numeric);
      create function public.assert_nhis_ccc_for_progress(p text) returns void language sql as $f$ select $f$;
      insert into public.users values
        ('${staff.pharmacist}', '${org}', 'pharmacist', null),
        ('${staff.assistant}', '${org}', 'assistant', null),
        ('${staff.outsider}', '${otherOrg}', 'pharmacist', null);
      insert into public.nhis_claims (id, organization_id, claim_number, ccc_no, status)
        values ('${claim}', '${org}', 'C1', '12345', 'draft');
      insert into public.nhis_claim_medicines (claim_id, prescribed_qty, unit_price) values ('${claim}', 10, 2);
    `)
    await db.exec(serveFunction)
  })
  afterAll(() => db.close())

  it('refused a pharmacist before this change', async () => {
    await expect(serveAs(staff.pharmacist)).rejects.toThrow('Only a Claims Officer or administrator')
  })

  it('still refuses assistants and another pharmacy’s pharmacist, and lets the pharmacist serve', async () => {
    await db.exec(migration)
    await db.exec(migration) // safe to run twice
    await expect(serveAs(staff.assistant)).rejects.toThrow('Only a pharmacist, Claims Officer or administrator')
    await expect(serveAs(staff.outsider)).rejects.toThrow('Only a pharmacist, Claims Officer or administrator')
    const { rows } = await serveAs(staff.pharmacist)
    expect(rows[0].result).toMatchObject({ status: 'served', total_amount: 20 })
  })
})
