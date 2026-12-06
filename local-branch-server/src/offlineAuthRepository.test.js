import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('offline PIN authentication', () => {
  it('stores only a facility-server-bound scrypt verifier, enforces lockout, and audits every attempt', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-offline-auth-'))
    const dbUrl = pathToFileURL(path.resolve('local-branch-server/src/db.js')).href
    const snapshotUrl = pathToFileURL(
      path.resolve('local-branch-server/src/cloudSnapshotRepository.js')
    ).href
    const authUrl = pathToFileURL(
      path.resolve('local-branch-server/src/offlineAuthRepository.js')
    ).href
    const httpAuthUrl = pathToFileURL(
      path.resolve('local-branch-server/src/httpAuth.js')
    ).href
    const script = `
      const { db, closeDatabase, getBranchMeta } = await import(${JSON.stringify(dbUrl)});
      const { importUsersSnapshot } = await import(${JSON.stringify(snapshotUrl)});
      const auth = await import(${JSON.stringify(authUrl)});
      const httpAuth = await import(${JSON.stringify(httpAuthUrl)});
      importUsersSnapshot([{
        id: 'staff-1', email: 'staff@example.com', full_name: 'Staff One',
        role: 'cashier', assigned_roles: ['cashier', 'inventory'],
        organization_id: 'org-1', branch_id: 'branch-1', is_active: true,
        can_refund: true
      }]);
      auth.setOfflineAccess({ targetUserId: 'staff-1', enabled: true, actorUserId: 'admin-1' });
      auth.enrollOfflinePin({ userId: 'staff-1', pin: '654321' });
      const stored = db.prepare(\`
        SELECT offline_pin_salt, offline_pin_hash FROM users WHERE id = ?
      \`).get('staff-1');
      const success = auth.authenticateOfflinePin({
        email: 'staff@example.com', pin: '654321'
      });
      const session = httpAuth.issueOfflineBranchUserSession(success);
      const validate = () => {
        const result = { next: false, status: null, body: null };
        const request = {
          branchUser: null,
          get: (name) => name === 'x-branch-user-session' ? session.token : ''
        };
        const response = {
          status: (status) => { result.status = status; return response; },
          json: (body) => { result.body = body; return response; }
        };
        httpAuth.requireBranchUserSession(request, response, () => { result.next = true; });
        return result;
      };
      const validBeforeReset = validate();
      auth.resetOfflinePin({ targetUserId: 'staff-1', actorUserId: 'admin-1' });
      const revokedAfterReset = validate();
      auth.enrollOfflinePin({ userId: 'staff-1', pin: '654321' });
      const failures = [];
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          auth.authenticateOfflinePin({ email: 'staff@example.com', pin: '111111' });
        } catch (error) {
          failures.push({ message: error.message, status: error.status });
        }
      }
      const row = db.prepare(\`
        SELECT offline_failed_attempts, offline_locked_until FROM users WHERE id = ?
      \`).get('staff-1');
      const audit = auth.listOfflineAuthAudit(20);
      const result = {
        stored,
        serverId: getBranchMeta('offline_auth_server_id'),
        success,
        validBeforeReset,
        revokedAfterReset,
        failures,
        row,
        events: audit.map((entry) => entry.event_type)
      };
      closeDatabase();
      console.log(JSON.stringify(result));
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

      expect(result.stored.offline_pin_salt).not.toContain('654321')
      expect(result.stored.offline_pin_hash).not.toContain('654321')
      expect(result.serverId).toMatch(/^[0-9a-f-]{36}$/i)
      expect(result.success).toMatchObject({
        id: 'staff-1',
        assignedRoles: ['cashier', 'inventory'],
        permissions: { can_refund: true },
      })
      expect(result.validBeforeReset).toMatchObject({ next: true, status: null })
      expect(result.revokedAfterReset).toMatchObject({ next: false, status: 401 })
      expect(result.failures).toHaveLength(5)
      expect(result.failures.at(-1)).toMatchObject({ status: 423 })
      expect(result.row.offline_failed_attempts).toBe(0)
      expect(new Date(result.row.offline_locked_until).getTime()).toBeGreaterThan(Date.now())
      expect(result.events.filter((event) => event.startsWith('offline_login.'))).toHaveLength(6)
      expect(result.events).toContain('offline_pin.enrolled')
      expect(result.events).toContain('offline_access.enabled')
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('offline sign-in with the normal password', () => {
  const run = (body) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-offline-password-'))
    const url = (file) => pathToFileURL(path.resolve('local-branch-server/src', file)).href
    const script = [
      'const { db, closeDatabase } = await import(' + JSON.stringify(url('db.js')) + ');',
      'const { importUsersSnapshot } = await import(' + JSON.stringify(url('cloudSnapshotRepository.js')) + ');',
      'const auth = await import(' + JSON.stringify(url('offlineAuthRepository.js')) + ');',
      "importUsersSnapshot([{ id: 'staff-1', email: 'staff@example.com', full_name: 'Staff One', role: 'cashier', assigned_roles: ['cashier'], organization_id: 'org-1', branch_id: 'branch-1', is_active: true }]);",
      "const attempt = (credential) => { try { return { ok: auth.authenticateOfflinePin({ email: 'staff@example.com', pin: credential }).id } } catch (error) { return { error: error.message, status: error.status } } };",
      'const result = {};',
      body,
      'closeDatabase();',
      'console.log(JSON.stringify(result));',
    ].join('\n')
    try {
      const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: path.resolve('local-branch-server'),
        env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'), ORGANIZATION_ID: 'org-1', BRANCH_ID: 'branch-1' },
        encoding: 'utf8',
      })
      return JSON.parse(output.trim().split(/\r?\n/).at(-1))
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }

  it('lets staff sign in offline with the password they used online, storing only a verifier', () => {
    const result = run(`
      result.before = attempt('Correct-horse-9');
      result.synced = auth.syncOfflinePassword({ userId: 'staff-1', password: 'Correct-horse-9' });
      result.stored = db.prepare('SELECT offline_password_salt AS salt, offline_password_hash AS hash FROM users WHERE id = ?').get('staff-1');
      result.right = attempt('Correct-horse-9');
      result.wrong = attempt('Correct-horse-8');
      result.users = auth.listOfflineAccessUsers().map((u) => ({ ready: u.offlinePasswordReady }));
      result.events = auth.listOfflineAuthAudit(20).map((e) => e.event_type);
    `)
    expect(result.before).toMatchObject({ status: 401 })
    expect(result.synced).toEqual({ stored: true, reason: '' })
    expect(result.stored.salt).not.toContain('Correct')
    expect(result.stored.hash).not.toContain('Correct')
    expect(result.right).toEqual({ ok: 'staff-1' })
    expect(result.wrong).toMatchObject({ status: 401, error: 'Offline email or password is invalid.' })
    expect(result.users).toEqual([{ ready: true }])
    expect(result.events).toContain('offline_password.synced')
  })

  it('replaces the stored password when it changes and still honours an enrolled PIN', () => {
    const result = run(`
      auth.syncOfflinePassword({ userId: 'staff-1', password: 'Old-password-1' });
      auth.syncOfflinePassword({ userId: 'staff-1', password: 'New-password-2' });
      result.old = attempt('Old-password-1');
      result.fresh = attempt('New-password-2');
      auth.setOfflineAccess({ targetUserId: 'staff-1', enabled: true, actorUserId: 'admin-1' });
      auth.enrollOfflinePin({ userId: 'staff-1', pin: '654321' });
      auth.syncOfflinePassword({ userId: 'staff-1', password: 'New-password-2' });
      result.pin = attempt('654321');
      result.password = attempt('New-password-2');
    `)
    expect(result.old).toMatchObject({ status: 401 })
    expect(result.fresh).toEqual({ ok: 'staff-1' })
    expect(result.pin).toEqual({ ok: 'staff-1' })
    expect(result.password).toEqual({ ok: 'staff-1' })
  })

  it('locks after five wrong passwords, like the PIN', () => {
    const result = run(`
      auth.syncOfflinePassword({ userId: 'staff-1', password: 'Right-password-1' });
      result.failures = [];
      for (let i = 0; i < 5; i += 1) result.failures.push(attempt('Wrong-password-1'));
      result.locked = attempt('Right-password-1');
    `)
    expect(result.failures.at(-1)).toMatchObject({ status: 423 })
    expect(result.locked).toMatchObject({ status: 423 })
  })

  it('stops password sign-in when an administrator revokes the person, and lets it be set again when re-enabled', () => {
    const result = run(`
      auth.syncOfflinePassword({ userId: 'staff-1', password: 'Right-password-1' });
      auth.setOfflineAccess({ targetUserId: 'staff-1', enabled: false, actorUserId: 'admin-1' });
      result.revoked = attempt('Right-password-1');
      result.hashAfterRevoke = db.prepare('SELECT offline_password_hash AS hash FROM users WHERE id = ?').get('staff-1').hash;
      result.syncWhileRevoked = auth.syncOfflinePassword({ userId: 'staff-1', password: 'Right-password-1' });
      auth.setOfflineAccess({ targetUserId: 'staff-1', enabled: true, actorUserId: 'admin-1' });
      result.syncAfterEnable = auth.syncOfflinePassword({ userId: 'staff-1', password: 'Right-password-1' });
      result.back = attempt('Right-password-1');
    `)
    expect(result.revoked).toMatchObject({ status: 401 })
    expect(result.hashAfterRevoke).toBeNull()
    expect(result.syncWhileRevoked).toEqual({ stored: false, reason: 'revoked' })
    expect(result.syncAfterEnable).toEqual({ stored: true, reason: '' })
    expect(result.back).toEqual({ ok: 'staff-1' })
  })

  it('can be turned off for the whole pharmacy and back on', () => {
    const result = run(`
      auth.syncOfflinePassword({ userId: 'staff-1', password: 'Right-password-1' });
      auth.setOfflinePasswordLoginEnabled({ enabled: false, actorUserId: 'admin-1' });
      result.off = attempt('Right-password-1');
      result.syncWhileOff = auth.syncOfflinePassword({ userId: 'staff-1', password: 'Right-password-1' });
      result.readyWhileOff = auth.listOfflineAccessUsers()[0].offlinePasswordReady;
      auth.setOfflinePasswordLoginEnabled({ enabled: true, actorUserId: 'admin-1' });
      result.on = attempt('Right-password-1');
    `)
    expect(result.off).toMatchObject({ status: 401 })
    expect(result.syncWhileOff).toEqual({ stored: false, reason: 'disabled' })
    expect(result.readyWhileOff).toBe(false)
    expect(result.on).toEqual({ ok: 'staff-1' })
  })

  it('refuses disabled staff, unknown staff and unusable passwords', () => {
    const result = run(`
      result.short = (() => { try { auth.syncOfflinePassword({ userId: 'staff-1', password: 'abc' }) } catch (e) { return e.status } })();
      result.unknown = (() => { try { auth.syncOfflinePassword({ userId: 'nobody', password: 'Right-password-1' }) } catch (e) { return e.status } })();
      auth.syncOfflinePassword({ userId: 'staff-1', password: 'Right-password-1' });
      db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run('staff-1');
      result.disabled = attempt('Right-password-1');
      result.disabledSync = (() => { try { auth.syncOfflinePassword({ userId: 'staff-1', password: 'Right-password-1' }) } catch (e) { return e.status } })();
    `)
    expect(result.short).toBe(400)
    expect(result.unknown).toBe(403)
    expect(result.disabled).toMatchObject({ status: 401 })
    expect(result.disabledSync).toBe(403)
  })
})
