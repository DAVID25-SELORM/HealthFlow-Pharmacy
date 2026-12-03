// @vitest-environment node
// The offline server's own code, in a separate process with a temporary database. Invented data.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const SOURCE = path.resolve(process.cwd(), 'local-branch-server/src')
let directory
let result

const run = () => {
  const module = (name) => JSON.stringify(pathToFileURL(path.join(SOURCE, name)).href)
  const code = `
    const { db, closeDatabase } = await import(${module('db.js')})
    const sales = await import(${module('salesRepository.js')})
    const { importSalesSnapshot } = await import(${module('cloudSnapshotRepository.js')})
    for (const id of ['drug-1', 'drug-2']) {
      db.prepare("INSERT INTO drugs (id, name, quantity, price, branch_id) VALUES (?, 'Invented medicine', 10, 2.5, 'branch-1')").run(id)
    }
    const session = sales.openLocalPosSession({ userId: 'staff-1', organizationId: 'org-1', branchId: 'branch-1', openingCash: 0 })
    const created = sales.createLocalSale({
      items: [
        { drugId: 'drug-1', quantity: 1, price: 2.5, instructions: { unit: 'tablet', amount: 2, timesPerDay: 3, days: 5, extra: 'dropped' } },
        { drugId: 'drug-2', quantity: 1, price: 2.5, instructions: { unit: 'bucket' } },
      ],
      paymentMethod: 'cash', amountPaid: 5, soldBy: 'staff-1', organizationId: 'org-1', branchId: 'branch-1', shiftId: session.id,
    })
    const stored = () => Object.fromEntries(sales.getLocalSale(created.sale.id).items.map((item) => [item.drug_id, item.instructions]))
    const before = stored()
    const queued = db.prepare("SELECT payload_json FROM sync_outbox WHERE event_type = 'sale.completed'").get().payload_json

    // The cloud's copy of the same sale replaces the lines, and knows nothing about instructions.
    importSalesSnapshot([{
      id: 'cloud-sale', sale_number: created.saleNumber, total_amount: 5, net_amount: 5,
      sale_items: [
        { id: 'cloud-line-1', drug_id: 'drug-1', drug_name: 'Invented medicine', quantity: 1, unit_price: 2.5, total_price: 2.5 },
        { id: 'cloud-line-2', drug_id: 'drug-2', drug_name: 'Invented medicine', quantity: 1, unit_price: 2.5, total_price: 2.5 },
      ],
    }])
    db.prepare("INSERT INTO users (id, email, full_name, role, assigned_roles_json, is_active) VALUES ('staff-1', 'seller@example.test', 'Invented Seller', 'cashier', '[]', 1)").run()
    const names = [sales.getLocalSellerName('staff-1'), sales.getLocalSellerName('nobody'), sales.getLocalSellerName(null)]
    console.log(JSON.stringify({ names, before, after: stored(), queued, lineIds: sales.getLocalSale(created.sale.id).items.map((item) => item.id) }))
    closeDatabase?.()
  `
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: directory,
    env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(directory, 'data', 'branch.sqlite'), ORGANIZATION_ID: '', BRANCH_ID: '' },
  }).toString()
  return JSON.parse(output.trim().split('\n').at(-1))
}

beforeAll(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-instructions-'))
  result = run()
}, 60000)

afterAll(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }))

describe('medicine instructions on the offline server', () => {
  it('are stored with the sale line in the checked form, and nothing unreadable is kept', () => {
    expect(JSON.parse(result.before['drug-1'])).toEqual({
      unit: 'tablet', amount: 2, timesPerDay: 3, whenNeeded: false, days: 5, timesOfDay: [], note: '',
    })
    expect(result.before['drug-2']).toBeNull()
  })

  it('stay after the cloud copy of the sale replaces its lines', () => {
    expect(result.lineIds).toEqual(['cloud-line-1', 'cloud-line-2'])
    expect(result.after).toEqual(result.before)
  })

  it('can be reprinted with the name of the person who served', () => {
    expect(result.names).toEqual(['Invented Seller', null, null])
  })

  it('are not part of what is sent to the cloud sale', () => {
    expect(result.queued).not.toContain('instructions')
  })
})
