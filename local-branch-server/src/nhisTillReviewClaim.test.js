// @vitest-environment node
// The claim a till NHIA sale leaves behind, from the app's own save function to the real offline server in its own
// process, with a temporary database and invented staff. Each rule on that path had its own tests, so nobody noticed
// that together they refused every claim the till tried to save. All names and numbers here are invented.
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import Database from 'better-sqlite3'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { TILL_REVIEW_CLAIM_STATE, toTillReviewSupplyState, toTillStaffNewClaim } from './nhisTillReviewClaim.js'

// The app's two branch calls, pointed at the real server with the signed-in person's headers.
const branch = vi.hoisted(() => ({ call: null, headers: null }))

vi.mock('../../src/lib/supabase', () => ({ supabase: {}, getCachedSupabaseSession: () => null }))
vi.mock('../../src/services/branchServerApi', () => {
  const send = async (route, options) => {
    const result = await branch.call(route, { headers: branch.headers, ...options })
    if (result.status >= 400) throw Object.assign(new Error(result.json?.error), { status: result.status })
    return result.json.data
  }
  return {
    shouldUseBranchServer: () => true,
    listBranchRecords: (resource) => send(`/api/${resource}?limit=1000`),
    createBranchRecord: (resource, payload) => send(`/api/${resource}`, { method: 'POST', body: payload }),
  }
})

const { createNhisClaim } = await import('../../src/services/nhisService.js')

const SOURCE = path.resolve(process.cwd(), 'local-branch-server/src')
const SERVER_KEY = crypto.randomBytes(24).toString('base64url')
const ENROLLMENT_TOKEN = crypto.randomBytes(24).toString('base64url')
const PIN = '482915'
const SALE_DAY = '2026-01-15'

let directory
let databasePath
let server
let base
let computer
const staff = {}

const freePort = () => new Promise((resolve) => {
  const probe = net.createServer()
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(port))
  })
})

const call = async (route, { method = 'GET', headers = {}, body } = {}) => {
  const response = await fetch(base + route, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  return { status: response.status, json: await response.json().catch(() => null) }
}

const readDatabase = (query, ...values) => {
  const db = new Database(databasePath, { readonly: true })
  try {
    return db.prepare(query).all(...values)
  } finally {
    db.close()
  }
}

const savedClaims = () => readDatabase(
  "SELECT data_json FROM offline_records WHERE entity_type = 'nhis_claims'",
).map((row) => JSON.parse(row.data_json))

const queuedForCloud = (claimId) => readDatabase(
  "SELECT payload_json FROM sync_outbox WHERE entity_type = 'nhis_claims' AND entity_id = ?", claimId,
).map((row) => JSON.parse(row.payload_json).record)

// The same two parts Sales.jsx puts on the claim (a contract test holds it to them).
const tillClaim = ({ memberNo, cccNo }) => ({
  claimData: {
    memberNo,
    surname: 'Invented',
    otherNames: 'Patient',
    cccNo,
    serviceDate: SALE_DAY,
    organizationType: 'pharmacy',
    notes: 'Auto-created from POS NHIA sale TEST-1.',
    ...TILL_REVIEW_CLAIM_STATE,
  },
  medicines: [{
    nhisDrugId: null,
    drugCode: 'TESTMED1',
    description: 'Invented medicine',
    unit: 'tablet',
    unitPrice: 0.5,
    ...toTillReviewSupplyState(6, SALE_DAY),
    dose: '',
    frequency: '',
    duration: '',
  }],
})

const saveAtTill = (claim) => createNhisClaim(claim.claimData, claim.medicines, {
  useBranchServer: true,
  pharmacyLevel: 'C',
  drugCatalog: [],
})

// What the offline server would receive, in its own field names.
const postedDraft = (overrides = {}) => ({
  member_no: '30000009',
  surname: 'Invented',
  ccc_no: '90909',
  service_date_from: SALE_DAY,
  status: 'draft',
  serving_status: 'pending',
  nhis_claim_medicines: [{ drug_code: 'TESTMED1', prescribed_qty: 2, dispensed_qty: 0, served_qty: 0, serving_status: 'pending' }],
  ...overrides,
})

beforeAll(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-till-claim-'))
  databasePath = path.join(directory, 'data', 'branch.sqlite')
  const port = await freePort()
  base = `http://127.0.0.1:${port}`
  branch.call = call
  const env = {
    ...process.env,
    BRANCH_SERVER_TOKEN: SERVER_KEY,
    HEALTHFLOW_WORKSTATION_ENROLLMENT_TOKEN: ENROLLMENT_TOKEN,
    PORT: String(port),
    HOST: '127.0.0.1',
    HEALTHFLOW_DB_PATH: databasePath,
    HEALTHFLOW_TLS_CERT_PATH: path.join(directory, 'none.crt'),
    HEALTHFLOW_TLS_KEY_PATH: path.join(directory, 'none.key'),
    HEALTHFLOW_TLS_PFX_PATH: '',
    HEALTHFLOW_UPDATE_MANIFEST_URL: '',
    SUPABASE_URL: '',
    SUPABASE_SYNC_KEY: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    ORGANIZATION_ID: '',
    BRANCH_ID: '',
  }
  server = spawn(process.execPath, [path.join(SOURCE, 'server.js')], { cwd: directory, env })
  let log = ''
  server.stdout.on('data', (chunk) => { log += chunk })
  server.stderr.on('data', (chunk) => { log += chunk })
  for (let attempt = 0; attempt < 120 && !log.includes('listening on'); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  if (!log.includes('listening on')) throw new Error(`The server did not start:\n${log}`)

  const repository = (name) => JSON.stringify(pathToFileURL(path.join(SOURCE, name)).href)
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    const { db } = await import(${repository('db.js')})
    const { enrollOfflinePin } = await import(${repository('offlineAuthRepository.js')})
    for (const role of ['admin', 'cashier']) {
      db.prepare('INSERT INTO users (id, email, full_name, role, assigned_roles_json, is_active, offline_access_enabled) VALUES (?, ?, ?, ?, ?, 1, 1)')
        .run('test-' + role, role + '@example.test', 'Invented ' + role, role, JSON.stringify([role]))
      enrollOfflinePin({ userId: 'test-' + role, pin: '${PIN}' })
    }
  `], { cwd: directory, env })

  const enrolled = await call('/api/workstations/enroll', {
    method: 'POST',
    body: { enrollmentToken: ENROLLMENT_TOKEN, computerName: 'TEST-COMPUTER' },
  })
  computer = {
    'x-healthflow-workstation-id': enrolled.json.data.id,
    'x-healthflow-workstation-secret': enrolled.json.data.secret,
  }
  for (const role of ['admin', 'cashier']) {
    const login = await call('/api/auth/offline-login', {
      method: 'POST', headers: computer, body: { email: `${role}@example.test`, pin: PIN },
    })
    staff[role] = { ...computer, 'x-branch-user-session': login.json.data.token }
  }

  const catalogue = await call('/api/nhis/drugs', {
    method: 'POST',
    headers: staff.admin,
    body: { code: 'TESTMED1', description: 'Invented medicine 500 mg tablet', unit: 'tablet', unit_price: 0.5, is_active: true },
  })
  expect(catalogue.status).toBe(201)
}, 90000)

afterAll(async () => {
  if (server) {
    const exited = new Promise((resolve) => server.once('exit', resolve))
    server.kill()
    await exited
  }
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
})

describe('the claim an NHIA sale at the till leaves behind', () => {
  it.each([
    ['a cashier', 'cashier', '10000001', '11111'],
    ['an administrator', 'admin', '10000002', '22222'],
  ])('is saved on the offline server when %s makes the sale', async (_who, role, memberNo, cccNo) => {
    branch.headers = staff[role]

    const claim = await saveAtTill(tillClaim({ memberNo, cccNo }))

    expect(claim.claim_number).toMatch(/^NHIS-OFF-/)
    expect(claim.status).toBe('draft')
  })

  it('waits for the cloud in the only form the cloud accepts from a branch: unserved', async () => {
    branch.headers = staff.cashier
    const claim = await saveAtTill(tillClaim({ memberNo: '10000003', cccNo: '33333' }))

    const [queued] = queuedForCloud(claim.id)

    // The cloud's branch sync takes a new claim only as draft, pending or in progress, with nothing supplied.
    expect(queued.status).toBe('draft')
    expect(queued.direct_served_at).toBeUndefined()
    expect(queued.created_by).toBe('test-cashier')
    expect(queued.nhis_claim_medicines).toHaveLength(1)
    expect(queued.nhis_claim_medicines[0]).toMatchObject({
      drug_code: 'TESTMED1',
      prescribed_qty: 6,
      served_qty: 0,
      dispensed_qty: 0,
      serving_status: 'pending',
      served_at: null,
      dispensary_date: SALE_DAY,
    })
  })

  it('is saved without a CC code when senior staff completed the sale without one', async () => {
    branch.headers = staff.admin

    const claim = await saveAtTill(tillClaim({ memberNo: '10000004', cccNo: '' }))

    expect(claim.status).toBe('draft')
  })

  it('is still held for review when the same member already has a claim that day', async () => {
    branch.headers = staff.cashier
    await saveAtTill(tillClaim({ memberNo: '10000005', cccNo: '55555' }))

    await expect(saveAtTill(tillClaim({ memberNo: '10000005', cccNo: '55555' })))
      .rejects.toThrow('Review the existing claim before continuing.')
  })

  it('could never be saved the way the till used to send it, as already served', async () => {
    branch.headers = staff.admin
    const old = tillClaim({ memberNo: '10000006', cccNo: '66666' })
    Object.assign(old.claimData, { status: 'returned_for_review', servingStatus: 'fully_served' })
    Object.assign(old.medicines[0], { servedQty: 6, dispensedQty: 6, servingStatus: 'fully_served' })

    await expect(saveAtTill(old)).rejects.toThrow('valid duration is required')

    // Even with directions filled in, the offline server may not record a supply.
    const direct = await call('/api/nhis/claims', {
      method: 'POST',
      headers: staff.admin,
      body: postedDraft({
        status: 'returned_for_review',
        serving_status: 'fully_served',
        nhis_claim_medicines: [{ drug_code: 'TESTMED1', dispensed_qty: 2, served_qty: 2, serving_status: 'fully_served', duration: '3 days' }],
      }),
    })
    expect(direct.status).toBe(409)
    expect(direct.json.error).toMatch(/requires an online medication coverage check/)
  })
})

describe('what staff who only sell may do', () => {
  it.each(['pending_serving', 'returned_for_review', 'served', undefined])('cannot add a claim with status %s', async (status) => {
    const before = savedClaims().length

    const result = await call('/api/nhis/claims', { method: 'POST', headers: staff.cashier, body: postedDraft({ status }) })

    expect(result.status).toBe(403)
    expect(savedClaims()).toHaveLength(before)
  })

  it('cannot record a supply inside a draft', async () => {
    const before = savedClaims().length

    const result = await call('/api/nhis/claims', {
      method: 'POST',
      headers: staff.cashier,
      body: postedDraft({ nhis_claim_medicines: [{ drug_code: 'TESTMED1', dispensed_qty: 2, served_qty: 2, serving_status: 'fully_served', duration: '3 days' }] }),
    })

    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(savedClaims()).toHaveLength(before)
  })

  it('cannot replace a claim that already exists by sending its identity', async () => {
    const original = await call('/api/nhis/claims', {
      method: 'POST', headers: staff.admin, body: postedDraft({ member_no: '20000001', ccc_no: '77777' }),
    })
    expect(original.status).toBe(201)
    const { id, claim_number: claimNumber } = original.json.data

    const attempt = await call('/api/nhis/claims', {
      method: 'POST',
      headers: staff.cashier,
      body: postedDraft({ id, local_id: id, claim_number: claimNumber, member_no: '20000002', ccc_no: '88888', created_by: 'test-admin' }),
    })

    expect(attempt.status).toBe(201)
    expect(attempt.json.data.id).not.toBe(id)
    expect(attempt.json.data.claim_number).not.toBe(claimNumber)
    expect(attempt.json.data.created_by).toBe('test-cashier')
    expect(savedClaims().find((claim) => claim.id === id)).toMatchObject({ member_no: '20000001', claim_number: claimNumber })
  })

  it('drops every identity field the request chooses', () => {
    const claim = toTillStaffNewClaim({
      id: 'a', local_id: 'b', claim_number: 'c', organization_id: 'd', branch_id: 'e',
      created_at: 'f', submission_month: 'g', created_by: 'h', status: 'draft', surname: 'Invented',
    }, 'seller')

    expect(claim).toEqual({ status: 'draft', surname: 'Invented', created_by: 'seller' })
    expect(toTillStaffNewClaim(undefined, 'seller')).toBeNull()
  })
})
