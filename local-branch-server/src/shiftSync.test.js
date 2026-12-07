import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('offline shift sync', () => {
  it('waits without losing anything while the cloud lacks the shift function, then pushes once it exists', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-shift-sync-'))
    const moduleUrl = (name) => JSON.stringify(pathToFileURL(path.resolve('local-branch-server/src', name)).href)
    const script = `
      const { db, closeDatabase } = await import(${moduleUrl('db.js')});
      const sales = await import(${moduleUrl('salesRepository.js')});
      const { syncPendingOutbox, syncPendingShifts } = await import(${moduleUrl('supabaseSync.js')});
      let cloudReady = false;
      const pushed = [];
      globalThis.fetch = async (url, options) => {
        const target = String(url);
        const headers = { 'Content-Type': 'application/json' };
        if (target.endsWith('/rpc/branch_sync_upsert_shift')) {
          if (!cloudReady) return new Response(JSON.stringify({ message: 'function does not exist' }), { status: 404, headers });
          pushed.push(JSON.parse(options.body));
          return new Response(JSON.stringify({ shift_id: 'x' }), { status: 200, headers });
        }
        if (target.endsWith('/rpc/branch_sync_create_sale_transaction')) {
          return new Response(JSON.stringify({ sale_id: 'cloud-sale', sale_number: 'T-1' }), { status: 200, headers });
        }
        throw new Error('Unexpected network request');
      };
      db.prepare("INSERT INTO drugs (id, name, quantity, price, branch_id) VALUES ('d1','Test',10,2.5,'branch-test')").run();
      const shift = sales.openLocalPosSession({ userId: 'staff-test', organizationId: 'org-test', branchId: 'branch-test', openingCash: 20 });
      sales.createLocalSale({ items: [{ drugId: 'd1', name: 'Test', quantity: 1, price: 2.5 }], paymentMethod: 'cash', amountPaid: 2.5, soldBy: 'staff-test', organizationId: 'org-test', branchId: 'branch-test', shiftId: shift.id });
      sales.addLocalPosCashMovement({ sessionId: shift.id, userId: 'staff-test', movementType: 'cash_out', amount: 4, direction: 'out', description: 'Float top-up' });
      await syncPendingOutbox(); await syncPendingShifts();
      const waiting = db.prepare('SELECT sync_status FROM local_pos_sessions WHERE id = ?').get(shift.id).sync_status;
      cloudReady = true;
      await syncPendingOutbox(); await syncPendingShifts();
      sales.closeLocalPosSession({ id: shift.id, userId: 'staff-test', countedCash: 18.5 });
      await syncPendingOutbox(); await syncPendingShifts();
      await syncPendingOutbox(); await syncPendingShifts();
      const finalStatus = db.prepare('SELECT sync_status FROM local_pos_sessions WHERE id = ?').get(shift.id).sync_status;
      const saleStatus = db.prepare('SELECT sync_status FROM sales').get().sync_status;
      closeDatabase();
      console.log(JSON.stringify({ waiting, finalStatus, saleStatus, pushed, shiftId: shift.id }));
    `
    try {
      const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: path.resolve('local-branch-server'),
        encoding: 'utf8',
        env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'), ORGANIZATION_ID: 'org-test', BRANCH_ID: 'branch-test', SUPABASE_URL: 'https://example.invalid', SUPABASE_SYNC_KEY: 'test-key', BRANCH_SYNC_TOKEN: 'test-token' },
      })
      const result = JSON.parse(output.trim().split(/\r?\n/).at(-1))
      expect(result.waiting).toBe('failed')
      expect(result.saleStatus).toBe('synced')
      expect(result.finalStatus).toBe('synced')
      const last = result.pushed.at(-1)
      expect(last.p_shift).toMatchObject({ id: result.shiftId, status: 'closed', counted_cash: 18.5, opening_cash: 20 })
      const delivered = result.pushed.flatMap((push) => push.p_movements.map((m) => m.movement_type)).sort()
      // each movement is delivered once; later pushes only carry the shift state
      expect(delivered).toEqual(['cash_out', 'opening_cash'])
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})
