// @vitest-environment node
// A pharmacy offline for days. Sales made in that time must still be waiting, untouched, when the internet returns.
// The real sync code runs in its own process against a temporary database, with an invented clock and the network
// replaced by a function that fails like a lost connection. Everything here is invented data.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const run = (body) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-long-outage-'))
  const moduleUrl = (name) => JSON.stringify(pathToFileURL(path.resolve('local-branch-server/src', name)).href)
  const script = `
    const { db, closeDatabase } = await import(${moduleUrl('db.js')});
    const sales = await import(${moduleUrl('salesRepository.js')});
    const { syncPendingOutbox, requeueOutboxStrandedByOutage } = await import(${moduleUrl('supabaseSync.js')});
    let mode = 'offline';
    const received = [];
    let requests = 0;
    // A record whose own request always ends like a dropped connection, for example because it is too large.
    let poisoned = '';
    globalThis.fetch = async (url, options) => {
      requests += 1;
      if (poisoned && String(options.body).includes(poisoned)) throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });
      if (mode === 'offline') throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND example.invalid'), { code: 'ENOTFOUND' }) });
      if (mode === 'unavailable') return new Response(JSON.stringify({message:'Service unavailable'}), {status:503,headers:{'Content-Type':'application/json'}});
      if (mode === 'invalid') return new Response(JSON.stringify({message:'Invalid sale payload', code:'400'}), {status:400,headers:{'Content-Type':'application/json'}});
      const payload = JSON.parse(options.body);
      received.push(payload.p_local_sale_id);
      return new Response(JSON.stringify({sale_id:'cloud-' + received.length,sale_number:'TEST-' + received.length}), {status:200,headers:{'Content-Type':'application/json'}});
    };
    db.prepare("INSERT INTO drugs (id, name, quantity, price, branch_id) VALUES ('drug-test', 'Test only', 50, 2.5, 'branch-test')").run();
    const shift = sales.openLocalPosSession({userId:'staff-test',organizationId:'org-test',branchId:'branch-test',openingCash:0});
    const sell = () => sales.createLocalSale({items:[{drugId:'drug-test',name:'Test only',quantity:1,price:2.5}],paymentMethod:'cash',amountPaid:2.5,soldBy:'staff-test',organizationId:'org-test',branchId:'branch-test',shiftId:shift.id}).sale.id;
    const OriginalDate = Date;
    let clock = OriginalDate.now();
    globalThis.Date = class extends OriginalDate { constructor(...args) { super(...(args.length ? args : [clock])); } static now() { return clock; } };
    const advance = (minutes) => { clock += minutes * 60 * 1000; };
    const outbox = (ids) => db.prepare('SELECT status, attempts, failure_category AS category, manual_intervention_required AS manual FROM sync_outbox WHERE entity_id IN (' + ids.map(() => '?').join(',') + ') ORDER BY created_at').all(...ids);
    ${body}
    closeDatabase();
  `
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: path.resolve('local-branch-server'),
      encoding: 'utf8',
      env: {
        ...process.env,
        HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'),
        ORGANIZATION_ID: 'org-test',
        BRANCH_ID: 'branch-test',
        SUPABASE_URL: 'https://example.invalid',
        SUPABASE_SYNC_KEY: 'test-key',
        BRANCH_SYNC_TOKEN: 'test-token',
      },
    })
    return JSON.parse(output.trim().split(/\r?\n/).at(-1))
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

describe('a pharmacy that loses the internet for days', () => {
  it('keeps every sale queued, nothing marked failed, and sends them all once when the internet returns', () => {
    const result = run(`
      const first = sell();
      const second = sell();
      const runs = [];
      for (let cycle = 0; cycle < 200; cycle += 1) { advance(30); runs.push(await syncPendingOutbox()); }
      const during = outbox([first, second]);
      mode = 'online';
      advance(30);
      const recovered = await syncPendingOutbox();
      const repeated = await syncPendingOutbox();
      console.log(JSON.stringify({ last: runs.at(-1), everFailed: runs.some((r) => r.failed > 0), during, recovered, repeated, after: outbox([first, second]), received, ids: [first, second] }));
    `)
    expect(result.everFailed).toBe(false)
    expect(result.last).toMatchObject({ offline: true, synced: 0, failed: 0 })
    expect(result.during).toEqual([
      { status: 'pending', attempts: 0, category: null, manual: 0 },
      { status: 'pending', attempts: 0, category: null, manual: 0 },
    ])
    expect(result.recovered).toMatchObject({ synced: 2, failed: 0 })
    expect(result.repeated.total).toBe(0)
    expect(result.after.map((row) => row.status)).toEqual(['synced', 'synced'])
    expect([...result.received].sort()).toEqual([...result.ids].sort())
  }, 90000)

  it('stops a round after two records cannot connect, instead of trying every queued sale in turn', () => {
    const result = run(`
      const ids = [sell(), sell(), sell(), sell()];
      advance(1);
      requests = 0;
      const round = await syncPendingOutbox();
      console.log(JSON.stringify({ round, requests, rows: outbox(ids) }));
    `)
    expect(result.requests).toBe(2)
    expect(result.round).toMatchObject({ offline: true, synced: 0, failed: 0, deferred: 4 })
    expect(result.rows.every((row) => row.status === 'pending' && row.attempts === 0)).toBe(true)
  }, 60000)

  it('does not let one record that always drops the connection hold back the ones behind it', () => {
    const result = run(`
      const stuck = sell();
      const others = [sell(), sell(), sell()];
      poisoned = stuck;
      mode = 'online';
      const rounds = [];
      for (let cycle = 0; cycle < 3; cycle += 1) { advance(30); rounds.push(await syncPendingOutbox()); }
      console.log(JSON.stringify({ rounds, stuckRow: outbox([stuck]), others: outbox(others), received, ids: others }));
    `)
    expect(result.rounds[0]).toMatchObject({ synced: 3, failed: 0, deferred: 1 })
    expect(result.rounds[0].offline).toBeUndefined()
    expect(result.others.map((row) => row.status)).toEqual(['synced', 'synced', 'synced'])
    expect([...result.received].sort()).toEqual([...result.ids].sort())
    // The record itself is neither lost nor marked failed; it is tried again each round.
    expect(result.stuckRow).toEqual([{ status: 'pending', attempts: 0, category: null, manual: 0 }])
  }, 60000)

  it('does not send a later change to a record while an earlier change to it is still waiting', () => {
    const result = run(`
      const first = sell();
      const original = db.prepare('SELECT * FROM sync_outbox WHERE entity_id = ?').get(first);
      db.prepare("INSERT INTO sync_outbox (id, event_type, entity_type, entity_id, payload_json, status, attempts, created_at, updated_at) VALUES ('later-change', ?, ?, ?, ?, 'pending', 0, '2099-01-01T00:00:00.000Z', ?)").run(original.event_type, original.entity_type, original.entity_id, original.payload_json, original.updated_at);
      advance(1);
      requests = 0;
      const round = await syncPendingOutbox();
      const later = db.prepare("SELECT status, attempts, last_error AS error FROM sync_outbox WHERE id = 'later-change'").get();
      console.log(JSON.stringify({ round, requests, later }));
    `)
    expect(result.requests).toBe(1)
    expect(result.later).toEqual({ status: 'pending', attempts: 0, error: null })
    expect(result.round).toMatchObject({ synced: 0, failed: 0, deferred: 2, offline: true })
  }, 60000)

  it('puts back sales that an earlier release had given up on only because of an outage', () => {
    const result = run(`
      const stranded = sell();
      const genuine = sell();
      db.prepare("UPDATE sync_outbox SET status='failed', failure_category='MANUAL_INTERVENTION', manual_intervention_required=1, attempts=6, last_error='TypeError: fetch failed' WHERE entity_id = ?").run(stranded);
      db.prepare("UPDATE sync_outbox SET status='failed', failure_category='MANUAL_INTERVENTION', manual_intervention_required=1, attempts=1, last_error='Invalid sale payload' WHERE entity_id = ?").run(genuine);
      const requeued = requeueOutboxStrandedByOutage();
      mode = 'online';
      advance(30);
      const recovered = await syncPendingOutbox();
      console.log(JSON.stringify({ requeued, recovered, rows: outbox([stranded, genuine]) }));
    `)
    expect(result.requeued).toBe(1)
    expect(result.recovered).toMatchObject({ synced: 1, failed: 0 })
    // The one that failed for a real reason is left for a person to look at.
    expect(result.rows).toEqual([
      { status: 'synced', attempts: 1, category: null, manual: 0 },
      { status: 'failed', attempts: 1, category: 'MANUAL_INTERVENTION', manual: 1 },
    ])
  }, 60000)

  it('still gives up on a sale the cloud refuses, and still counts attempts when the cloud itself is unavailable', () => {
    const result = run(`
      const refused = sell();
      mode = 'invalid';
      advance(30);
      const invalid = await syncPendingOutbox();
      const refusedRow = outbox([refused]);
      db.prepare('UPDATE sync_outbox SET status = ?, failure_category = NULL, manual_intervention_required = 0, attempts = 0').run('pending');
      mode = 'unavailable';
      advance(30);
      const unavailable = await syncPendingOutbox();
      console.log(JSON.stringify({ invalid, refusedRow, unavailable, afterUnavailable: outbox([refused]) }));
    `)
    expect(result.invalid).toMatchObject({ failed: 1, synced: 0 })
    expect(result.refusedRow).toEqual([{ status: 'failed', attempts: 1, category: 'VALIDATION', manual: 1 }])
    expect(result.unavailable).toMatchObject({ failed: 1 })
    expect(result.unavailable.offline).toBeUndefined()
    expect(result.afterUnavailable).toEqual([{ status: 'failed', attempts: 1, category: 'TRANSIENT', manual: 0 }])
  }, 60000)
})
