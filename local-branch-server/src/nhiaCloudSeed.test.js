import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

// Runs the repository against a throwaway database, as the other NHIA repository tests do.
const runScenario = (body) => {
  const testDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-nhia-cloud-seed-'))
  const repositoryUrl = pathToFileURL(path.resolve('local-branch-server/src/nhiaRepository.js')).href
  const databaseUrl = pathToFileURL(path.resolve('local-branch-server/src/db.js')).href
  const script = `
    const repo = await import(${JSON.stringify(repositoryUrl)});
    const { db, closeDatabase } = await import(${JSON.stringify(databaseUrl)});
    const result = await (async () => { ${body} })();
    closeDatabase();
    console.log(JSON.stringify(result));
  `
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: path.resolve('local-branch-server'),
      env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(testDirectory, 'branch.sqlite') },
      encoding: 'utf8',
    })
    return JSON.parse(output.trim().split(/\r?\n/).at(-1))
  } finally {
    fs.rmSync(testDirectory, { recursive: true, force: true })
  }
}

const CLOUD_SETTINGS = `{
  claimControlMode: 'direct_api',
  integrationMode: 'claimit_assisted',
  apiBaseUrl: 'https://nhia.example.test',
  memberLookupEndpointPath: '/api/hmis/genCCC',
  providerId: 'P-100',
  credentialCode: 'C-1',
  claimsOfficerName: 'Officer',
  credentials: { apiKey: 'CLOUD-KEY-MUST-NOT-COPY', apiSecret: 'CLOUD-SECRET-MUST-NOT-COPY', password: 'pw' },
  apiKey: 'CLOUD-KEY-MUST-NOT-COPY',
  username: 'cloud-user',
}`

describe('copying NHIA settings from the cloud to an offline server', () => {
  it('fills in an unconfigured server without secrets and without queueing an upload', () => {
    const result = runScenario(`
      const before = repo.getNhiaSettings();
      const seeded = repo.seedNhiaSettingsFromCloud(${CLOUD_SETTINGS});
      const after = repo.getNhiaSettings({ includeCredentials: true });
      const queued = db.prepare("SELECT COUNT(*) AS n FROM sync_outbox WHERE event_type = 'nhia_config.updated'").get().n;
      return { beforeMode: before?.claimControlMode || 'manual', seeded, after: {
        mode: after.claimControlMode, path: after.memberLookupEndpointPath, base: after.apiBaseUrl,
        hasApiKey: Boolean(after.hasApiKey), hasApiSecret: Boolean(after.hasApiSecret),
        apiKey: after.credentials?.apiKey || '', username: after.username || '',
      }, queued };
    `)
    expect(result.beforeMode).toBe('manual')
    expect(result.seeded).toMatchObject({ applied: true })
    expect(result.after.mode).toBe('direct_api')
    expect(result.after.path).toBe('/api/hmis/genCCC')
    expect(result.after.base).toBe('https://nhia.example.test')
    expect(result.after.hasApiKey).toBe(false)
    expect(result.after.hasApiSecret).toBe(false)
    expect(result.after.apiKey).toBe('')
    expect(result.after.username).toBe('')
    expect(result.queued).toBe(0)
  })

  it('never replaces settings an administrator already saved on this server', () => {
    const result = runScenario(`
      repo.saveNhiaSettings({ claimControlMode: 'claimit_bridge', apiBaseUrl: 'https://local.example.test' }, { fromCloud: true });
      const seeded = repo.seedNhiaSettingsFromCloud(${CLOUD_SETTINGS});
      const after = repo.getNhiaSettings();
      return { seeded, mode: after.claimControlMode, base: after.apiBaseUrl };
    `)
    expect(result.seeded).toEqual({ applied: false, reason: 'already_configured' })
    expect(result.mode).toBe('claimit_bridge')
    expect(result.base).toBe('https://local.example.test')
  })

  it('does nothing when the cloud itself is on manual entry', () => {
    const result = runScenario(`
      const seeded = repo.seedNhiaSettingsFromCloud({ claimControlMode: 'manual' });
      return { seeded, mode: repo.getNhiaSettings()?.claimControlMode || 'manual' };
    `)
    expect(result.seeded).toEqual({ applied: false, reason: 'nothing_to_copy' })
    expect(result.mode).toBe('manual')
  })
})
