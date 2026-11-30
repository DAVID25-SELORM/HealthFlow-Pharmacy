// @vitest-environment node
// NHIA claims that used up their attempts only because the internet was down are sent again when the server starts.
// Real database code in its own process, temporary database, invented claims.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('NHIA claims after an internet outage', () => {
  it('puts back claims that failed only because of the outage and leaves the rest alone', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-nhia-outage-'))
    const moduleUrl = (name) => JSON.stringify(pathToFileURL(path.resolve('local-branch-server/src', name)).href)
    const script = `
      const { db, closeDatabase } = await import(${moduleUrl('db.js')});
      const { resumeNhiaClaimsStrandedByOutage } = await import(${moduleUrl('nhiaRepository.js')});
      const insert = db.prepare("INSERT INTO nhia_claims (id, claim_number, patient_name, member_number, service_date, total_amount, status, retry_count, next_retry_at, last_error) VALUES (?, ?, 'Invented Patient', '0000000', '2030-01-01', 10, ?, ?, ?, ?)");
      const later = '2031-01-01T00:00:00.000Z';
      insert.run('lost-connection', 'C-1', 'failed', 3, later, 'TypeError: fetch failed');
      insert.run('lost-dns', 'C-2', 'failed', 3, later, 'getaddrinfo ENOTFOUND example.invalid');
      insert.run('refused-by-nhia', 'C-3', 'failed', 3, later, 'NHIA API returned HTTP 400: invalid member');
      insert.run('waiting', 'C-4', 'ready', 0, null, null);
      insert.run('lost-but-submitted', 'C-5', 'submitted', 1, null, 'fetch failed');
      const resumed = resumeNhiaClaimsStrandedByOutage();
      const rows = db.prepare('SELECT id, status, retry_count AS retries, next_retry_at AS next FROM nhia_claims ORDER BY claim_number').all();
      closeDatabase();
      console.log(JSON.stringify({ resumed, rows }));
    `
    try {
      const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: path.resolve('local-branch-server'),
        encoding: 'utf8',
        env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'), ORGANIZATION_ID: '', BRANCH_ID: '' },
      })
      const result = JSON.parse(output.trim().split(/\r?\n/).at(-1))
      expect(result.resumed).toBe(2)
      expect(result.rows).toEqual([
        { id: 'lost-connection', status: 'failed', retries: 0, next: null },
        { id: 'lost-dns', status: 'failed', retries: 0, next: null },
        { id: 'refused-by-nhia', status: 'failed', retries: 3, next: '2031-01-01T00:00:00.000Z' },
        { id: 'waiting', status: 'ready', retries: 0, next: null },
        { id: 'lost-but-submitted', status: 'submitted', retries: 1, next: null },
      ])
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }, 60000)
})
