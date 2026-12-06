import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('offline stock changes', () => {
  it('saves new medicines and stock changes locally, sends differences, and settles after sync', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-stock-'))
    const moduleUrl = (name) => JSON.stringify(pathToFileURL(path.resolve('local-branch-server/src', name)).href)
    const script = `
      const { db, closeDatabase } = await import(${moduleUrl('db.js')});
      const stock = await import(${moduleUrl('stockRepository.js')});
      const { searchLocalInventory } = await import(${moduleUrl('inventoryRepository.js')});
      const { syncPendingOutbox } = await import(${moduleUrl('supabaseSync.js')});
      const calls = [];
      process.on('uncaughtException', (e) => { console.log(JSON.stringify({ fatal: String(e.stack) })); process.exit(0); });
      globalThis.fetch = async (url, options) => {
        const target = String(url);
        const headers = { 'Content-Type': 'application/json' };
        if (target.includes('/rpc/branch_sync_')) {
          calls.push({ name: target.split('/rpc/')[1], body: JSON.parse(options.body) });
          return new Response('{}', { status: 200, headers });
        }
        throw new Error('Unexpected network request');
      };
      try {
      const created = stock.createLocalDrug({ userId: 'u1', drug: { name: 'Offline Amox', batchNumber: 'B1', expiryDate: '2030-01-01', quantity: 10, price: 5, costPrice: 3 } });
      const found = searchLocalInventory({ term: 'offline amox' }).map((d) => d.id);
      const restocked = stock.updateLocalDrug({ userId: 'u1', drugId: created.id, drug: { quantity: 25, price: 6 }, notes: 'Supplier delivery' });
      const writeOff = stock.updateLocalDrug({ userId: 'u1', drugId: created.id, drug: { quantity: 20 } });
      let badName = '';
      try { stock.createLocalDrug({ userId: 'u1', drug: { name: '<b>x', quantity: 1, price: 1 } }); } catch (e) { badName = e.message; }
      const pendingBefore = db.prepare("SELECT sync_status FROM drugs WHERE id = ?").get(created.id).sync_status;
      await syncPendingOutbox();
      const after = db.prepare("SELECT sync_status, quantity FROM drugs WHERE id = ?").get(created.id);
      closeDatabase();
      console.log(JSON.stringify({ created, found, restocked, writeOff, badName, pendingBefore, after, calls }));
      } catch (e) { console.log(JSON.stringify({ fatal: String(e.stack) })); }
    `
    try {
      const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: path.resolve('local-branch-server'),
        encoding: 'utf8',
        env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'), ORGANIZATION_ID: 'org-test', BRANCH_ID: 'branch-test', SUPABASE_URL: 'https://example.invalid', SUPABASE_SYNC_KEY: 'test-key', BRANCH_SYNC_TOKEN: 'test-token' },
      })
      const result = JSON.parse(output.trim().split(/\r?\n/).at(-1))
      expect(result.fatal).toBeUndefined()
      expect(result.found).toEqual([result.created.id])
      expect(result.restocked.quantity).toBe(25)
      expect(result.restocked.price).toBe(6)
      expect(result.writeOff.quantity).toBe(20)
      expect(result.badName).toContain('not allowed')
      expect(result.pendingBefore).toBe('pending')
      const names = result.calls.map((call) => call.name)
      expect(names).toEqual([
        'branch_sync_create_drug',
        'branch_sync_update_drug',
        'branch_sync_apply_stock_adjustment',
        'branch_sync_apply_stock_adjustment',
      ])
      expect(result.calls[0].body.p_drug.quantity).toBe(10)
      expect(result.calls[1].body.p_fields).toEqual({ price: 6 })
      expect(result.calls[2].body).toMatchObject({ p_delta: 15, p_movement_type: 'purchase' })
      expect(result.calls[3].body).toMatchObject({ p_delta: -5, p_movement_type: 'adjustment' })
      expect(result.after).toEqual({ sync_status: 'synced', quantity: 20 })
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})
