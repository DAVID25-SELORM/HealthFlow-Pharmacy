import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

const bridgeEnabled = (env) => {
  const url = JSON.stringify(pathToFileURL(path.resolve('local-branch-server/src/config.js')).href)
  const output = execFileSync(process.execPath, ['--input-type=module', '--eval', `const { config } = await import(${url}); console.log(config.claimBridge.enabled)`], {
    cwd: path.resolve('local-branch-server'),
    encoding: 'utf8',
    env: { ...process.env, CLAIM_BRIDGE_ENABLED: '', CLAIM_BRIDGE_TOKEN: '', CLAIMIT_UPSTREAM_BASE_URL: '', ...env },
  })
  return output.trim().split(/\r?\n/).at(-1)
}

const ADDRESS = 'https://claims.example.invalid'
const STRONG = 'invented-bridge-key-that-is-long-enough-0001'

describe('a CLAIM-it bridge left over from an old install', () => {
  it('stays off when only the address was left behind', () => {
    expect(bridgeEnabled({ CLAIMIT_UPSTREAM_BASE_URL: ADDRESS })).toBe('false')
    expect(bridgeEnabled({ CLAIMIT_UPSTREAM_BASE_URL: ADDRESS, CLAIM_BRIDGE_TOKEN: 'short' })).toBe('false')
  })

  it('still works as before with an address and a strong key, or when switched on explicitly', () => {
    expect(bridgeEnabled({ CLAIMIT_UPSTREAM_BASE_URL: ADDRESS, CLAIM_BRIDGE_TOKEN: STRONG })).toBe('true')
    expect(bridgeEnabled({ CLAIM_BRIDGE_ENABLED: 'true' })).toBe('true')
  })
})
