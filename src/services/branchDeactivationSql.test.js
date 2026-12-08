// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

const migration = new URL('../../supabase/migrations/20261209090000_block_deactivating_branch_in_use.sql', import.meta.url)
let db

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    create table branches (id int primary key, is_active boolean not null default true, name text);
    create table drugs (id int primary key, branch_id int, quantity numeric, status text);
    create table branch_stock_transfers (id int primary key, source_branch_id int, destination_branch_id int, status text);
  `)
  await db.exec(await readFile(migration, 'utf8'))
}, 30000)
afterAll(async () => db?.close())
beforeEach(async () => {
  await db.exec(`delete from drugs; delete from branch_stock_transfers; delete from branches;
    insert into branches(id, name) values (1, 'East'), (2, 'West');`)
})

const deactivate = () => db.exec('update branches set is_active = false where id = 1')

it('refuses while the branch holds stock', async () => {
  await db.exec("insert into drugs values (1, 1, 5, 'active')")
  await expect(deactivate()).rejects.toThrow('still holds stock')
})

it('refuses while a transfer is on the way to or from the branch', async () => {
  await db.exec("insert into branch_stock_transfers values (1, 2, 1, 'pending')")
  await expect(deactivate()).rejects.toThrow('on the way')
  await db.exec("update branch_stock_transfers set source_branch_id = 1, destination_branch_id = 2")
  await expect(deactivate()).rejects.toThrow('on the way')
})

it('allows an emptied branch, and other edits to a branch in use', async () => {
  await db.exec("insert into drugs values (1, 1, 0, 'active'), (2, 1, 9, 'inactive'), (3, 2, 9, 'active')")
  await db.exec("insert into branch_stock_transfers values (1, 2, 1, 'received')")
  await db.exec("update branches set name = 'East 2' where id = 1")
  await deactivate()
  expect((await db.query('select is_active from branches where id = 1')).rows[0].is_active).toBe(false)
})
