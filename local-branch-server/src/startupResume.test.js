// @vitest-environment node
// The real server, started on a database that holds work an earlier release gave up on because of an outage.
// With no internet (the cloud address cannot be reached), the work must be queued again and must stay queued.
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { afterAll, describe, expect, it } from 'vitest'

const SOURCE = path.resolve(process.cwd(), 'local-branch-server/src')
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-startup-resume-'))
afterAll(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }))

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer()
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(port))
  })
})

describe('starting the real server after an internet outage', () => {
  it('queues stranded work again, keeps it queued while offline, and says so', async () => {
    const databasePath = path.join(directory, 'data', 'branch.sqlite')
    const port = await freePort()
    const env = {
      ...process.env,
      BRANCH_SERVER_TOKEN: 'invented-server-key-for-this-test-only',
      PORT: String(port),
      HOST: '127.0.0.1',
      HEALTHFLOW_DB_PATH: databasePath,
      HEALTHFLOW_TLS_CERT_PATH: path.join(directory, 'none.crt'),
      HEALTHFLOW_TLS_KEY_PATH: path.join(directory, 'none.key'),
      HEALTHFLOW_TLS_PFX_PATH: '',
      HEALTHFLOW_UPDATE_MANIFEST_URL: '',
      HEALTHFLOW_AUTO_BACKUP_ENABLED: 'false',
      // Nothing listens here, so every request to "the cloud" fails like a lost connection.
      SUPABASE_URL: 'https://127.0.0.1:9',
      SUPABASE_SYNC_KEY: 'invented-publishable-key',
      BRANCH_SYNC_TOKEN: 'invented-sync-token',
      ORGANIZATION_ID: 'org-test',
      BRANCH_ID: 'branch-test',
      SYNC_INTERVAL_SECONDS: '5',
    }
    const moduleUrl = (name) => JSON.stringify(pathToFileURL(path.join(SOURCE, name)).href)
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      const { db, closeDatabase } = await import(${moduleUrl('db.js')});
      const sales = await import(${moduleUrl('salesRepository.js')});
      db.prepare("INSERT INTO drugs (id, name, quantity, price, branch_id) VALUES ('drug-test', 'Test only', 10, 2.5, 'branch-test')").run();
      const shift = sales.openLocalPosSession({userId:'staff-test',organizationId:'org-test',branchId:'branch-test',openingCash:0});
      const id = sales.createLocalSale({items:[{drugId:'drug-test',name:'Test only',quantity:1,price:2.5}],paymentMethod:'cash',amountPaid:2.5,soldBy:'staff-test',organizationId:'org-test',branchId:'branch-test',shiftId:shift.id}).sale.id;
      db.prepare("UPDATE sync_outbox SET status='failed', failure_category='MANUAL_INTERVENTION', manual_intervention_required=1, attempts=6, last_error='TypeError: fetch failed' WHERE entity_id = ?").run(id);
      db.prepare("INSERT INTO nhia_claims (id, claim_number, patient_name, member_number, service_date, total_amount, status, retry_count, next_retry_at, last_error, organization_id) VALUES ('claim-1', 'C-1', 'Invented Patient', '0000000', '2030-01-01', 10, 'failed', 3, '2031-01-01T00:00:00.000Z', 'getaddrinfo ENOTFOUND example.invalid', 'org-test')").run();
      closeDatabase();
    `], { cwd: directory, env })

    const child = spawn(process.execPath, [path.join(SOURCE, 'server.js')], { cwd: directory, env })
    let log = ''
    child.stdout.on('data', (chunk) => { log += chunk })
    child.stderr.on('data', (chunk) => { log += chunk })
    try {
      for (let attempt = 0; attempt < 120 && !log.includes('listening on'); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      expect(log).toContain('listening on')
      expect(log).toContain('Queued again after an internet outage: 1 sync event(s), 1 NHIA claim(s).')
      // Long enough for the sync worker to try, and fail to reach the cloud, at least once.
      await new Promise((resolve) => setTimeout(resolve, 8000))
    } finally {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill()
      await exited
    }

    const db = new Database(databasePath, { readonly: true })
    try {
      const event = db.prepare('SELECT status, attempts, failure_category AS category, manual_intervention_required AS manual FROM sync_outbox').get()
      expect(event).toEqual({ status: 'pending', attempts: 0, category: null, manual: 0 })
      expect(db.prepare("SELECT sync_status FROM sales").pluck().get()).not.toBe('failed')
      expect(db.prepare("SELECT retry_count FROM nhia_claims WHERE id = 'claim-1'").pluck().get()).toBe(0)
    } finally {
      db.close()
    }
  }, 60000)
})
