import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('local POS shift enforcement', () => {
  it('rejects sales before explicit opening and after closing the session', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-pos-shift-'))
    const dbUrl = pathToFileURL(path.resolve('local-branch-server/src/db.js')).href
    const salesUrl = pathToFileURL(
      path.resolve('local-branch-server/src/salesRepository.js')
    ).href
    const script = `
      const { db, closeDatabase } = await import(${JSON.stringify(dbUrl)});
      const sales = await import(${JSON.stringify(salesUrl)});
      db.prepare(\`
        INSERT INTO drugs (id, name, quantity, price, branch_id)
        VALUES ('drug-1', 'Test medicine', 10, 2.5, 'branch-1')
      \`).run();
      const payload = {
        items: [{ drugId: 'drug-1', name: 'Test medicine', quantity: 1, price: 2.5 }],
        paymentMethod: 'cash', amountPaid: 2.5, soldBy: 'staff-1',
        organizationId: 'org-1', branchId: 'branch-1'
      };
      let beforeOpen = '';
      try { sales.createLocalSale(payload); } catch (error) { beforeOpen = error.message; }
      const session = sales.openLocalPosSession({
        userId: 'staff-1', organizationId: 'org-1', branchId: 'branch-1', openingCash: 10
      });
      const completed = sales.createLocalSale({ ...payload, shiftId: session.id });
      sales.closeLocalPosSession({
        id: session.id, userId: 'staff-1', countedCash: 12.5
      });
      let afterClose = '';
      try {
        sales.createLocalSale({ ...payload, shiftId: session.id });
      } catch (error) { afterClose = error.message; }
      console.log(JSON.stringify({ beforeOpen, session, completed, afterClose }));
      closeDatabase();
    `

    try {
      const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: path.resolve('local-branch-server'),
        env: {
          ...process.env,
          HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'),
          ORGANIZATION_ID: 'org-1',
          BRANCH_ID: 'branch-1',
        },
        encoding: 'utf8',
      })
      const result = JSON.parse(output.trim().split(/\r?\n/).at(-1))
      expect(result.beforeOpen).toContain('Open a POS shift')
      expect(result.session).toMatchObject({
        userId: 'staff-1',
        branchId: 'branch-1',
        status: 'open',
      })
      expect(result.completed.sale.shiftId).toBe(result.session.id)
      expect(result.afterClose).toContain('not open')
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('queues a completed sale only once when payment completion is replayed', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-pos-replay-'))
    const dbUrl = pathToFileURL(path.resolve('local-branch-server/src/db.js')).href
    const salesUrl = pathToFileURL(path.resolve('local-branch-server/src/salesRepository.js')).href
    const script = `
      const { db, closeDatabase } = await import(${JSON.stringify(dbUrl)});
      const sales = await import(${JSON.stringify(salesUrl)});
      db.prepare("INSERT INTO drugs (id, name, quantity, price, branch_id) VALUES ('drug-1', 'Test medicine', 10, 2.5, 'branch-1')").run();
      const session = sales.openLocalPosSession({ userId: 'staff-1', organizationId: 'org-1', branchId: 'branch-1', openingCash: 0 });
      const created = sales.createLocalSale({
        items: [{ drugId: 'drug-1', name: 'Test medicine', quantity: 1, price: 2.5 }],
        paymentMethod: 'momo', paymentStatus: 'pending_payment', soldBy: 'staff-1',
        organizationId: 'org-1', branchId: 'branch-1', shiftId: session.id
      });
      sales.markLocalSalePaidAndQueueSync({ saleId: created.sale.id, paymentReference: 'ref-1' });
      sales.markLocalSalePaidAndQueueSync({ saleId: created.sale.id, paymentReference: 'ref-1' });
      const events = db.prepare("SELECT count(*) AS count FROM sync_outbox WHERE event_type = 'sale.completed' AND entity_id = ?").get(created.sale.id);
      console.log(JSON.stringify(events));
      closeDatabase();
    `

    try {
      const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: path.resolve('local-branch-server'),
        env: {
          ...process.env,
          HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'),
          ORGANIZATION_ID: 'org-1',
          BRANCH_ID: 'branch-1',
        },
        encoding: 'utf8',
      })
      expect(JSON.parse(output.trim().split(/\r?\n/).at(-1))).toEqual({ count: 1 })
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('local shift cash tracking', () => {
  it('tracks opening cash, cash sales and manual movements and links sales to the local shift', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-pos-cash-'))
    const dbUrl = pathToFileURL(path.resolve('local-branch-server/src/db.js')).href
    const salesUrl = pathToFileURL(path.resolve('local-branch-server/src/salesRepository.js')).href
    const script = `
      const { db, closeDatabase } = await import(${JSON.stringify(dbUrl)});
      const sales = await import(${JSON.stringify(salesUrl)});
      db.prepare("INSERT INTO drugs (id, name, quantity, price, branch_id) VALUES ('drug-1','Test',10,2.5,'branch-1')").run();
      const session = sales.openLocalPosSession({ userId: 'staff-1', organizationId: 'org-1', branchId: 'branch-1', openingCash: 10 });
      sales.createLocalSale({ items: [{ drugId: 'drug-1', name: 'Test', quantity: 2, price: 2.5 }],
        paymentMethod: 'cash', amountPaid: 5, soldBy: 'staff-1', organizationId: 'org-1', branchId: 'branch-1', shiftId: session.id });
      sales.addLocalPosCashMovement({ sessionId: session.id, userId: 'staff-1', movementType: 'cash_out', amount: 3, direction: 'out', description: 'Change run' });
      const current = sales.getOpenLocalPosSession({ userId: 'staff-1' });
      const movements = sales.listLocalPosCashMovements({ sessionId: session.id });
      const outbox = db.prepare("SELECT payload_json FROM sync_outbox WHERE event_type = 'sale.completed'").get();
      let wrongUser = '';
      try { sales.addLocalPosCashMovement({ sessionId: session.id, userId: 'staff-2', amount: 1, direction: 'in' }); } catch (e) { wrongUser = e.message; }
      console.log(JSON.stringify({ current, movements, payload: JSON.parse(outbox.payload_json), wrongUser, sessionId: session.id }));
      closeDatabase();
    `
    try {
      const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: path.resolve('local-branch-server'),
        env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'), ORGANIZATION_ID: 'org-1', BRANCH_ID: 'branch-1' },
        encoding: 'utf8',
      })
      const result = JSON.parse(output.trim().split(/\r?\n/).at(-1))
      expect(result.current.expectedCash).toBe(12)
      expect(result.movements.map((m) => [m.movement_type, m.sync_status])).toEqual([
        ['opening_cash', 'pending'],
        ['sale_cash', 'derived'],
        ['cash_out', 'pending'],
      ])
      expect(result.payload.sale_payload.local_shift_id).toBe(result.sessionId)
      expect(result.payload.sale_payload.shift_id).toBeNull()
      expect(result.wrongUser).toContain('Open POS shift not found')
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('local shift drawer and insurance cash top-up (SHIFT-001)', () => {
  it('adds the patient cash portion of an insurance sale once, and not a card or MoMo portion', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-pos-topup-'))
    const dbUrl = pathToFileURL(path.resolve('local-branch-server/src/db.js')).href
    const salesUrl = pathToFileURL(path.resolve('local-branch-server/src/salesRepository.js')).href
    const script = `
      const { db, closeDatabase } = await import(${JSON.stringify(dbUrl)});
      const sales = await import(${JSON.stringify(salesUrl)});
      db.prepare("INSERT INTO drugs (id, name, quantity, price, branch_id) VALUES ('drug-1','Test',20,10,'branch-1')").run();
      const session = sales.openLocalPosSession({ userId: 'staff-1', organizationId: 'org-1', branchId: 'branch-1', openingCash: 10 });
      const base = { items: [{ drugId: 'drug-1', name: 'Test', quantity: 10, price: 10 }], paymentMethod: 'insurance',
        insuranceCoveredAmount: 70, insuranceTopUpAmount: 30, soldBy: 'staff-1', organizationId: 'org-1', branchId: 'branch-1', shiftId: session.id };
      sales.createLocalSale({ ...base, insuranceTopUpPaymentMethod: 'cash' });
      const afterCash = sales.getOpenLocalPosSession({ userId: 'staff-1' }).expectedCash;
      sales.createLocalSale({ ...base, insuranceTopUpPaymentMethod: 'momo' });
      const afterMomo = sales.getOpenLocalPosSession({ userId: 'staff-1' }).expectedCash;
      const movements = sales.listLocalPosCashMovements({ sessionId: session.id });
      console.log(JSON.stringify({ afterCash, afterMomo, movements }));
      closeDatabase();
    `
    try {
      const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: path.resolve('local-branch-server'),
        env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'), ORGANIZATION_ID: 'org-1', BRANCH_ID: 'branch-1' },
        encoding: 'utf8',
      })
      const result = JSON.parse(output.trim().split(/\r?\n/).at(-1))
      expect(result.afterCash).toBe(40)
      expect(result.afterMomo).toBe(40)
      expect(result.movements.map((m) => [m.movement_type, m.amount, m.sync_status])).toEqual([
        ['opening_cash', 10, 'pending'],
        ['sale_cash', 30, 'derived'],
      ])
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})
