import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

// Runs the real pull against a throwaway database and a pretend cloud holding invented stock.
const runPull = ({ cloudCount, supportsPaging = true, forceFull = true }) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'healthflow-stock-'))
  const url = (file) => JSON.stringify(pathToFileURL(path.resolve('local-branch-server/src', file)).href)
  const script = `
    const { db, closeDatabase } = await import(${url('db.js')});
    const { importInventorySnapshot, listLocalInventory } = await import(${url('inventoryRepository.js')});
    const { pullInventorySnapshot } = await import(${url('supabaseSync.js')});
    const row = (n) => ({ id: 'item-' + String(n).padStart(2, '0'), name: 'Item ' + String(n).padStart(2, '0'), quantity: 1, price: 2, supplier: 'Example Supplier', reorder_level: 3, status: 'active' });
    importInventorySnapshot([row(90), row(91)]);
    db.prepare("UPDATE drugs SET sync_status = 'pending' WHERE id = 'item-91'").run();
    const cloud = Array.from({ length: ${cloudCount} }, (_, i) => row(i + 1));
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      if (body.p_offset !== undefined && !${supportsPaging}) {
        return new Response(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
      }
      const offset = body.p_offset || 0;
      return new Response(JSON.stringify({ drugs: cloud.slice(offset, offset + body.p_limit) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const result = await pullInventorySnapshot({ forceFull: ${forceFull}, pageSize: 4, overlap: 1 });
    const local = listLocalInventory({ limit: 100 });
    closeDatabase();
    console.log(JSON.stringify({ result, ids: local.map((drug) => drug.id), first: local[0] }));
  `
  try {
    const output = execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: path.resolve('local-branch-server'),
      encoding: 'utf8',
      env: { ...process.env, HEALTHFLOW_DB_PATH: path.join(directory, 'branch.sqlite'), SUPABASE_URL: 'https://example.invalid', SUPABASE_SYNC_KEY: 'test-sync-key', BRANCH_SYNC_TOKEN: 'test-sync-token', ORGANIZATION_ID: 'org-test', BRANCH_ID: 'branch-test' },
    })
    return JSON.parse(output.trim().split(/\r?\n/).at(-1))
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

const ids = (count) => Array.from({ length: count }, (_, i) => 'item-' + String(i + 1).padStart(2, '0'))

describe('offline inventory download', () => {
  it('downloads every page and drops stock the cloud no longer sends, keeping unsent changes', () => {
    const { result, ids: local, first } = runPull({ cloudCount: 10 })
    expect(result.incomplete).toBe(false)
    expect(result.removed).toBe(1)
    expect(local).toEqual([...ids(10), 'item-91'])
    expect(first).toMatchObject({ supplier: 'Example Supplier', reorder_level: 3, status: 'active' })
  })

  it('reports an incomplete download and removes nothing when the cloud cannot page', () => {
    const { result, ids: local } = runPull({ cloudCount: 10, supportsPaging: false })
    expect(result.incomplete).toBe(true)
    expect(result.removed).toBe(0)
    expect(local).toEqual([...ids(4), 'item-90', 'item-91'])
  })

  it('still completes a small list on a cloud without paging', () => {
    const { result, ids: local } = runPull({ cloudCount: 3, supportsPaging: false })
    expect(result.incomplete).toBe(false)
    expect(local).toEqual([...ids(3), 'item-91'])
  })

  it('never removes anything on an empty answer', () => {
    const { result, ids: local } = runPull({ cloudCount: 0 })
    expect(result.removed).toBe(0)
    expect(local).toEqual(['item-90', 'item-91'])
  })
})
