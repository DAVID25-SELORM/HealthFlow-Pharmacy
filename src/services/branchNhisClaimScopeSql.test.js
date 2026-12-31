// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const migration = new URL('../../supabase/migrations/20261211090000_branch_scope_nhis_claims.sql', import.meta.url)
const signature = 'public.get_nhis_ccc_duplicate_candidates(text, uuid, text, date, uuid, integer, integer)'
const lookup = (filter) => `
  create function public.get_nhis_ccc_duplicate_candidates(text, uuid, text, date, uuid, integer, integer)
  returns setof int language sql stable security invoker as $$ select id from public.nhis_claims c ${filter} order by id $$;`
const B1 = '00000000-0000-0000-0000-000000000001'
const B2 = '00000000-0000-0000-0000-000000000002'
const base = `
  create role authenticated; create role anon;
  create function public.user_branch_scope() returns uuid language sql stable security definer as
    $$ select nullif(current_setting('test.branch', true), '')::uuid $$;
  create function public.user_organization_id() returns int language sql stable as $$ select 1 $$;
  create table public.nhis_claims (id int, organization_id int default 1, branch_id uuid, status text default 'draft');
  create table public.nhis_claim_medicines (id int, claim_id int);
  alter table public.nhis_claims enable row level security;
  alter table public.nhis_claim_medicines enable row level security;
  create policy all_claims on public.nhis_claims for all to authenticated using (true) with check (true);
  create policy all_lines on public.nhis_claim_medicines for all to authenticated using (true) with check (true);
  grant select, insert, update, delete on public.nhis_claims, public.nhis_claim_medicines to authenticated;
  insert into public.nhis_claims (id, branch_id) values (1, '${B1}'), (2, '${B2}'), (3, null);
  insert into public.nhis_claim_medicines values (10, 1), (20, 2), (30, 3);
`
let db

beforeAll(async () => {
  db = new PGlite()
  await db.exec(base + lookup('where c.organization_id = public.user_organization_id()') + `
    -- Stands in for the serving and correction steps, which run with their owner's rights.
    create function public.owner_step(p int) returns void language sql security definer as
      $$ update public.nhis_claims set status = 'served' where id = p $$;`)
  const sql = await readFile(migration, 'utf8')
  await db.exec(sql)
  await db.exec(sql) // safe to run again
}, 30000)
afterAll(async () => db?.close())

const asStaffOf = async (branch, run) => {
  await db.exec(`set test.branch = '${branch}'; set role authenticated`)
  try {
    return await run()
  } finally {
    await db.exec('reset role')
  }
}
const ids = async (sql) => (await db.query(sql)).rows.map((row) => Object.values(row)[0])
const duplicates = `select * from ${signature.split('(')[0]}(null, null, null, null, null, 0, 200)`

describe('NHIS claim branch scope', () => {
  it('shows branch staff their own claims, their medicines and claims with no branch', async () => {
    await asStaffOf(B1, async () => {
      expect(await ids('select id from nhis_claims order by id')).toEqual([1, 3])
      expect(await ids('select id from nhis_claim_medicines order by id')).toEqual([10, 30])
    })
  })

  it('leaves administrators and staff with no branch unlimited', async () => {
    await asStaffOf('', async () => {
      expect(await ids('select id from nhis_claims order by id')).toEqual([1, 2, 3])
      expect(await ids('select id from nhis_claim_medicines order by id')).toEqual([10, 20, 30])
    })
  })

  it('keeps the duplicate-claim lookup looking at every branch', async () => {
    await asStaffOf(B1, async () => expect(await ids(duplicates)).toEqual([1, 2, 3]))
  })

  it('refuses another branch even through a step that skips row rules', async () => {
    await asStaffOf(B1, async () => {
      await expect(db.query('select owner_step(2)')).rejects.toThrow('belongs to another branch')
      await expect(db.exec(`insert into nhis_claims (id, branch_id) values (9, '${B2}')`)).rejects.toThrow(/another branch|row-level security/)
      await expect(db.exec('insert into nhis_claim_medicines values (99, 2)')).rejects.toThrow('row-level security')
      await db.query('select owner_step(1)')
      await db.query('select owner_step(3)')
    })
    await asStaffOf('', async () => { await db.query('select owner_step(2)') })
  })

  it('refuses to widen a lookup that does not filter by pharmacy', async () => {
    const bare = new PGlite()
    try {
      await bare.exec(base + lookup('where true'))
      await expect(bare.exec(await readFile(migration, 'utf8'))).rejects.toThrow('does not filter')
    } finally {
      await bare.close()
    }
  }, 30000)
})
