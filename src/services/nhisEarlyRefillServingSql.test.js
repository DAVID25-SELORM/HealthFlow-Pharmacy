// @vitest-environment node
// NHIS-010: the real migration, run in an in-memory database. The surrounding tables and the coverage check are
// small stand-ins; the coverage check returns whatever earlier supplies a test lists. All data is invented.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MIGRATION = 'supabase/migrations/20261201090000_allow_approved_early_refill_serving.sql'
const ORG = '10000000-0000-0000-0000-000000000001'
const OTHER_ORG = '10000000-0000-0000-0000-000000000002'
const user = (n) => `20000000-0000-0000-0000-00000000000${n}`
const PHARMACIST = user(1)
const ASSISTANT = user(2)
const ADMIN = user(3)
const CLAIMS_OFFICER = user(4)
const ASSIGNED_CLAIMS_OFFICER = user(5)
const INACTIVE = user(6)
const OUTSIDER = user(7)
const claim = (n) => `30000000-0000-0000-0000-00000000000${n}`
const TODAY = '2030-03-10'
const REFUSAL = 'Review the previous dispensing before serving.'

let db

const signIn = (id) => db.query("select set_config('test.uid', $1, false)", [id || ''])

const earlierSupply = ({
  member = 'TESTMEMBER1', code = 'TEST01', matchType = 'early_refill_review',
  previous = '2030-03-01', end = '2030-03-30', source = 'Test facility', otherFacility = false,
  reference = 'TEST-CLAIM-1', quantity = 30,
} = {}) => db.query(
  'insert into test_supplies values ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
  [member, code, matchType, previous, end, source, otherFacility, reference, quantity],
)

const approve = async (overrides = {}) => {
  const input = {
    member: 'TEST-MEMBER-1', hin: null, code: 'test01', date: TODAY, quantity: 30, dose: '1', frequency: 'daily',
    duration: '30 days', claimId: null, reason: 'prescriber_requested', note: null, confirmed: false, ...overrides,
  }
  const result = await db.query(
    'select approve_nhis_early_refill($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as approval',
    [input.member, input.hin, input.code, input.date, input.quantity, input.dose, input.frequency, input.duration,
      input.claimId, input.reason, input.note, input.confirmed],
  )
  return result.rows[0].approval
}

const serve = ({ claimId = claim(1), code = 'TEST01', quantity = 30, date = TODAY } = {}) => db.query(
  `insert into nhis_claim_medicines (claim_id, drug_code, description, served_qty, serving_status, dispensary_date, frequency, duration)
   values ($1, $2, 'Test medicine', $3, 'fully_served', $4, 'daily', '30 days') returning id`,
  [claimId, code, quantity, date],
)

const status = async (overrides = {}) => {
  const input = {
    member: 'TEST-MEMBER-1', hin: null, code: 'TEST01', date: TODAY, quantity: 30, claimId: null, ...overrides,
  }
  const result = await db.query(
    'select get_nhis_early_refill_status($1,$2,$3,$4,$5,$6,$7,$8,$9) as status',
    [input.member, input.hin, input.code, input.date, input.quantity, '1', 'daily', '30 days', input.claimId],
  )
  return result.rows[0].status
}

const approvals = async () => (await db.query('select * from nhis_early_refill_approvals order by approved_at')).rows

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table organizations (id uuid primary key);
    create table users (id uuid primary key, organization_id uuid, role varchar not null,
      assigned_roles text[] not null default '{}', is_active boolean default true);
    create function user_organization_id() returns uuid language sql stable security definer as
      $$ select organization_id from users where id = auth.uid() $$;
    grant usage on schema auth to authenticated, anon;
    create table nhis_claims (id uuid primary key, organization_id uuid, member_no text, hin text, service_date_from date);
    create table nhis_drugs (id uuid primary key, organization_id uuid, code text, generic_name text, strength text, dosage_form text);
    create table nhis_claim_medicines (id uuid primary key default gen_random_uuid(), claim_id uuid references nhis_claims,
      drug_code text, nhis_drug_id uuid, description text, served_qty numeric not null default 0,
      serving_status text not null default 'pending', dispensary_date date, served_at timestamptz, dose text,
      frequency text, duration text);
    create function is_valid_nhis_clinical_frequency(p text) returns boolean language sql as $$ select coalesce(btrim(p), '') <> '' $$;
    create function is_valid_nhis_clinical_duration(p text) returns boolean language sql as $$ select coalesce(btrim(p), '') <> '' $$;
    create function nhis_medicine_dispensing_date(p_dispensary_date date, p_served_at timestamptz, p_service_date date)
      returns date language sql immutable as
      $$ select coalesce(p_dispensary_date, (p_served_at at time zone 'Africa/Accra')::date, p_service_date) $$;
    create function lock_nhis_coverage_identifiers(p_member text, p_hin text) returns void language sql as $$ select $$;
    create table test_supplies (member text, code text, match_type text, previous_date date, coverage_end date, source text,
      other_facility boolean, reference text, quantity numeric);
    create function check_nhis_active_medication_overlap(
      p_member_no text, p_hin text, p_medicine_code text, p_service_date date, p_current_claim_id uuid,
      p_current_organization_id uuid, p_generic_name text, p_strength text, p_dosage_form text,
      p_requested_quantity numeric, p_dose text, p_frequency text, p_duration text)
    returns table (match_type text, medicine_code text, medicine_description text, previous_dispensed_date date,
      coverage_end_date date, remaining_days int, source_label text, risk_reasons text[], previous_claim_reference text,
      previous_quantity_supplied numeric)
    language sql security definer as $$
      select s.match_type, s.code, 'Test medicine', s.previous_date, s.coverage_end,
        (s.coverage_end - p_service_date)::int, s.source,
        case when s.other_facility then array['Previous supply was recorded by another participating facility.'] else array[]::text[] end,
        case when s.other_facility then null else s.reference end, s.quantity
      from test_supplies s
      where s.member = upper(regexp_replace(coalesce(p_member_no, ''), '[^A-Za-z0-9]', '', 'g'))
        and s.code = upper(btrim(p_medicine_code)) and s.coverage_end >= p_service_date
      order by s.previous_date desc, s.reference
      limit 5
    $$;
    create function guard_nhis_active_coverage_on_serve() returns trigger language plpgsql as $$ begin return new; end $$;
    create trigger guard_nhis_active_coverage_on_serve before insert or update on nhis_claim_medicines
      for each row execute function guard_nhis_active_coverage_on_serve();
  `)
  await db.exec(readFileSync(MIGRATION, 'utf8'))
  await db.exec(`
    insert into organizations values ('${ORG}'), ('${OTHER_ORG}');
    insert into users (id, organization_id, role, assigned_roles, is_active) values
      ('${PHARMACIST}', '${ORG}', 'pharmacist', '{}', true),
      ('${ASSISTANT}', '${ORG}', 'assistant', '{}', true),
      ('${ADMIN}', '${ORG}', 'admin', '{}', true),
      ('${CLAIMS_OFFICER}', '${ORG}', 'claims_officer', '{}', true),
      ('${ASSIGNED_CLAIMS_OFFICER}', '${ORG}', 'assistant', '{claims_officer}', true),
      ('${INACTIVE}', '${ORG}', 'pharmacist', '{}', false),
      ('${OUTSIDER}', '${OTHER_ORG}', 'pharmacist', '{}', true);
    insert into nhis_claims values
      ('${claim(1)}', '${ORG}', 'TEST-MEMBER-1', null, '${TODAY}'),
      ('${claim(2)}', '${ORG}', 'TEST-MEMBER-1', null, '${TODAY}'),
      ('${claim(3)}', '${ORG}', 'TEST-MEMBER-2', null, '${TODAY}'),
      ('${claim(4)}', '${OTHER_ORG}', 'TEST-MEMBER-1', null, '${TODAY}');
  `)
}, 60000)

beforeEach(async () => {
  await db.exec('delete from nhis_claim_medicines; delete from nhis_early_refill_approvals; delete from test_supplies;')
  await signIn(PHARMACIST)
})

afterAll(async () => { await db?.close() })

describe('serving while an earlier supply still covers the patient', () => {
  it('is still refused without an approval', async () => {
    await earlierSupply()
    await expect(serve()).rejects.toThrow(
      `Cannot serve Test medicine: previously dispensed on 2030-03-01, with coverage through 2030-03-30 (20 day(s) remaining). ${REFUSAL}`,
    )
    expect((await db.query('select count(*)::int as n from nhis_claim_medicines')).rows[0].n).toBe(0)
  })

  it('is unaffected when there is no earlier supply', async () => {
    await expect(serve()).resolves.toBeTruthy()
    expect(await approvals()).toEqual([])
  })

  it('is allowed after approval, and the approval records who, why, and what they were shown', async () => {
    await earlierSupply()
    const approval = await approve()
    expect(approval).toMatchObject({ max_quantity: 30, dispensing_date: TODAY, other_facility: false })
    await serve()
    const [row] = await approvals()
    expect(row).toMatchObject({
      organization_id: ORG, member_key: 'TESTMEMBER1', medicine_code: 'TEST01', reason_code: 'prescriber_requested',
      approved_by: PHARMACIST, approved_by_role: 'pharmacist', consumed_claim_id: claim(1),
    })
    expect(row.alerts).toHaveLength(1)
    expect(row.consumed_at).toBeTruthy()
  })

  it('lets the same claim be saved again, but not a second claim', async () => {
    await earlierSupply()
    await approve()
    const { rows } = await serve()
    await expect(db.query('update nhis_claim_medicines set served_qty = 20 where id = $1', [rows[0].id])).resolves.toBeTruthy()
    await expect(serve({ claimId: claim(2) })).rejects.toThrow(REFUSAL)
    // A claim that rewrites its medicine lines keeps its approval.
    await db.query('delete from nhis_claim_medicines where claim_id = $1', [claim(1)])
    await expect(serve()).resolves.toBeTruthy()
  })

  it('keeps the approval unused when the save is undone', async () => {
    await earlierSupply()
    await approve()
    await db.exec('begin')
    await serve()
    await db.exec('rollback')
    expect((await approvals())[0].consumed_claim_id).toBeNull()
    await expect(serve({ claimId: claim(2) })).resolves.toBeTruthy()
  })

  it('does not stretch to a larger quantity, another day, another medicine or another patient', async () => {
    await earlierSupply()
    await earlierSupply({ code: 'TEST02' })
    await earlierSupply({ member: 'TESTMEMBER2' })
    await approve()
    await expect(serve({ quantity: 31 })).rejects.toThrow(REFUSAL)
    await expect(serve({ date: '2030-03-11' })).rejects.toThrow(REFUSAL)
    await expect(serve({ code: 'TEST02' })).rejects.toThrow(REFUSAL)
    await expect(serve({ claimId: claim(3) })).rejects.toThrow(REFUSAL)
    await expect(serve({ quantity: 30 })).resolves.toBeTruthy()
  })

  it('does not cover another pharmacy using the same patient number', async () => {
    await earlierSupply()
    await approve()
    await signIn(OUTSIDER)
    await expect(serve({ claimId: claim(4) })).rejects.toThrow(REFUSAL)
  })

  it('lapses if it is never used', async () => {
    await earlierSupply()
    await approve()
    await db.exec("update nhis_early_refill_approvals set expires_at = now() - interval '1 minute'")
    await expect(serve()).rejects.toThrow(REFUSAL)
  })

  it('does not cover a supply that appeared after the approval', async () => {
    await earlierSupply()
    await approve()
    await earlierSupply({ previous: '2030-03-05', reference: 'TEST-CLAIM-2' })
    await expect(serve()).rejects.toThrow(REFUSAL)
  })

  it.each([
    ['a different claim on the same dates', { reference: 'TEST-CLAIM-2' }],
    ['one that looks exactly the same', {}],
  ])('does not cover a second supply that appeared after the approval: %s', async (_label, details) => {
    // From another pharmacy there is no claim reference, so two supplies can look identical.
    const shared = { otherFacility: true }
    await earlierSupply(shared)
    await approve({ confirmed: true })
    await earlierSupply({ ...shared, ...details })
    await expect(serve()).rejects.toThrow(REFUSAL)
  })

  it('checks every warning, not only the first, so an incomplete earlier supply still blocks', async () => {
    await earlierSupply({ previous: '2030-03-05' })
    await approve()
    await db.exec('delete from test_supplies')
    await earlierSupply({ previous: '2030-03-05' })
    await earlierSupply({ previous: '2030-02-20', reference: 'TEST-CLAIM-3', matchType: 'partial_previous_supply' })
    await expect(serve()).rejects.toThrow(REFUSAL)
  })

  it('still demands a dose schedule and duration', async () => {
    await earlierSupply()
    await approve()
    await expect(db.query(
      `insert into nhis_claim_medicines (claim_id, drug_code, served_qty, serving_status, dispensary_date)
       values ($1, 'TEST01', 30, 'fully_served', $2)`, [claim(1), TODAY],
    )).rejects.toThrow('Dosage schedule/frequency is required')
  })
})

describe('the question the app asks before it stops someone', () => {
  beforeEach(async () => { await earlierSupply() })

  it('says no until someone approves, then lets other staff see that it was approved', async () => {
    expect(await status()).toEqual({ approved: false })
    await approve()
    await signIn(ASSISTANT)
    expect(await status()).toMatchObject({ approved: true, reason_code: 'prescriber_requested', approved_by_role: 'pharmacist' })
    // Asking does not use the approval up.
    expect((await approvals())[0].consumed_claim_id).toBeNull()
  })

  it('answers the same way as the serving rule', async () => {
    await approve()
    for (const difference of [{ quantity: 31 }, { date: '2030-03-11' }, { member: 'TEST-MEMBER-2' }]) {
      expect(await status(difference)).toEqual({ approved: false })
    }
    await serve()
    expect(await status({ claimId: claim(2) })).toEqual({ approved: false })
    expect(await status()).toEqual({ approved: false })
    expect(await status({ claimId: claim(1) })).toMatchObject({ approved: true })
  })

  it('says no once a blocking warning appears', async () => {
    await approve()
    await earlierSupply({ previous: '2030-02-20', reference: 'TEST-CLAIM-2', matchType: 'partial_previous_supply' })
    expect(await status()).toEqual({ approved: false })
  })

  it('tells another pharmacy nothing, and refuses a claim that is not theirs', async () => {
    await approve()
    await signIn(OUTSIDER)
    expect(await status()).toEqual({ approved: false })
    await expect(status({ claimId: claim(1) })).rejects.toThrow('outside your organization')
    await signIn(null)
    await expect(status()).rejects.toThrow('Active organization membership')
  })

  it.each([
    'select find_nhis_early_refill_approval(null, null, null, null, null, 1, null, array[]::text[])',
    'select nhis_early_refill_review(null, null, null, \'X\', null, 1, null, null, null, null)',
  ])('keeps its internal functions closed to the app: %s', async (statement) => {
    await db.exec('set role authenticated')
    try {
      await expect(db.query(statement)).rejects.toThrow('permission denied')
    } finally {
      await db.exec('reset role')
    }
  })
})

describe('who may approve, and what may be approved', () => {
  beforeEach(async () => { await earlierSupply() })

  it.each([
    ['a pharmacist', PHARMACIST, 'pharmacist'],
    ['an administrator', ADMIN, 'admin'],
    ['a claims officer', CLAIMS_OFFICER, 'claims_officer'],
    ['someone assigned the claims officer role', ASSIGNED_CLAIMS_OFFICER, 'claims_officer'],
  ])('lets %s approve', async (_label, id, role) => {
    await signIn(id)
    await expect(approve()).resolves.toBeTruthy()
    expect((await approvals())[0]).toMatchObject({ approved_by: id, approved_by_role: role })
  })

  it.each([
    ['other staff', ASSISTANT, 'Only a pharmacist'],
    ['a deactivated account', INACTIVE, 'Active organization membership'],
    ['nobody signed in', null, 'Sign in to approve'],
  ])('refuses %s', async (_label, id, message) => {
    await signIn(id)
    await expect(approve()).rejects.toThrow(message)
    expect(await approvals()).toEqual([])
  })

  it('refuses a claim that belongs to another pharmacy', async () => {
    await expect(approve({ claimId: claim(4) })).rejects.toThrow('outside your organization')
  })

  it('needs a reason from the list, with words when the reason is "other"', async () => {
    await expect(approve({ reason: null })).rejects.toThrow('Choose the reason')
    await expect(approve({ reason: 'because' })).rejects.toThrow('Choose the reason')
    await expect(approve({ reason: 'other', note: '  ' })).rejects.toThrow('Write the reason')
    await expect(approve({ reason: 'other', note: 'Invented reason for the test' })).resolves.toBeTruthy()
  })

  it('needs a patient, a medicine and a quantity', async () => {
    await expect(approve({ member: ' - ', hin: '' })).rejects.toThrow('member number or HIN')
    await expect(approve({ code: ' ' })).rejects.toThrow('medicine code')
    await expect(approve({ quantity: 0 })).rejects.toThrow('quantity')
  })

  it('refuses when there is nothing to approve', async () => {
    await expect(approve({ code: 'TEST09' })).rejects.toThrow('no earlier supply to approve')
  })

  it.each(['partial_previous_supply', 'possible_completion_supply'])('refuses while a warning is %s', async (matchType) => {
    await earlierSupply({ previous: '2030-02-20', reference: 'TEST-CLAIM-2', matchType })
    await expect(approve()).rejects.toThrow('may be incomplete')
  })

  it.each(['exact_code', 'same_ingredient'])('allows the %s warning the export tick also releases', async (matchType) => {
    await db.exec('delete from test_supplies')
    await earlierSupply({ matchType })
    await approve()
    await expect(serve()).resolves.toBeTruthy()
  })

  it('refuses when five warnings are returned, because there could be more', async () => {
    for (const n of [2, 3, 4, 5]) await earlierSupply({ reference: `TEST-CLAIM-${n}` })
    await expect(approve()).rejects.toThrow('Too many earlier supplies')
    await expect(serve()).rejects.toThrow(REFUSAL)
  })

  it('needs the prescriber confirmed when another pharmacy supplied it', async () => {
    await db.exec('delete from test_supplies')
    await earlierSupply({ otherFacility: true })
    await expect(approve()).rejects.toThrow('Confirm that the prescriber asked')
    await expect(approve({ confirmed: true })).resolves.toMatchObject({ other_facility: true })
    expect((await approvals())[0]).toMatchObject({ prescriber_confirmed: true, other_facility: true })
  })
})

describe('the approval records themselves', () => {
  beforeEach(async () => {
    await earlierSupply()
    await approve()
  })

  const asSignedIn = async (id, statement) => {
    await signIn(id)
    await db.exec('set role authenticated')
    try {
      return await db.query(statement)
    } finally {
      await db.exec('reset role')
    }
  }

  it('can be read only by the pharmacy that made them', async () => {
    expect((await asSignedIn(ASSISTANT, 'select * from nhis_early_refill_approvals')).rows).toHaveLength(1)
    expect((await asSignedIn(OUTSIDER, 'select * from nhis_early_refill_approvals')).rows).toHaveLength(0)
  })

  it.each([
    ['inserted', `insert into nhis_early_refill_approvals (organization_id, member_key, medicine_code, dispensing_date, max_quantity, reason_code, alerts, approved_by, approved_by_role)
      values ('${ORG}', 'X', 'X', '${TODAY}', 1, 'other', '[]', '${PHARMACIST}', 'admin')`],
    ['changed', 'update nhis_early_refill_approvals set max_quantity = 9999'],
    ['deleted', 'delete from nhis_early_refill_approvals'],
  ])('cannot be %s directly, even by an approver', async (_label, statement) => {
    await expect(asSignedIn(PHARMACIST, statement)).rejects.toThrow('permission denied')
  })

  it('cannot be created by someone who is not signed in to the app', async () => {
    await db.exec('set role anon')
    try {
      await expect(approve()).rejects.toThrow('permission denied')
    } finally {
      await db.exec('reset role')
    }
  })

  it('survives the migration being run twice', async () => {
    await expect(db.exec(readFileSync(MIGRATION, 'utf8'))).resolves.toBeTruthy()
    expect(await approvals()).toHaveLength(1)
  })
})
