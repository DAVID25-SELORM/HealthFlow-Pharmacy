// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'

const migration = new URL('../../supabase/migrations/20261210110000_branch_scope_nhis_claim_payments.sql', import.meta.url)
const tables = ['nhis_claim_payments']
let db

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role authenticated;
    create function public.user_branch_scope() returns int language sql stable as
      $$ select nullif(current_setting('test.branch', true), '')::int $$;
    ${tables.map((t) => `
      create table public.${t} (id int, branch_id int);
      alter table public.${t} enable row level security;
      create policy ${t}_all on public.${t} for all to authenticated using (true) with check (true);
      grant select, insert on public.${t} to authenticated;
      insert into public.${t} values (1, 1), (2, 2), (3, null);`).join('')}
  `)
  await db.exec(await readFile(migration, 'utf8'))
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
const ids = async (table) => (await db.query(`select id from ${table} order by id`)).rows.map((row) => row.id)

it.each(tables)('limits branch staff to their branch in %s', async (table) => {
  await asStaffOf(1, async () => {
    expect(await ids(table)).toEqual([1, 3])
    await expect(db.exec(`insert into ${table} values (9, 2)`)).rejects.toThrow('row-level security')
  })
  await asStaffOf('', async () => expect(await ids(table)).toEqual([1, 2, 3]))
})

it('refuses to run when the branch helper is missing', async () => {
  const bare = new PGlite()
  try {
    await bare.exec('create role authenticated; create table public.nhis_claim_payments (id int, branch_id int);')
    await expect(bare.exec(await readFile(migration, 'utf8'))).rejects.toThrow('user_branch_scope() is missing')
  } finally {
    await bare.close()
  }
})
