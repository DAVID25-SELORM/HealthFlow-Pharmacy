import { beforeEach, describe, expect, it, vi } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))

vi.mock('../lib/supabase', () => ({
  invokeSupabaseFunction: mocks.invoke,
  invokeSupabaseFunctionResponse: vi.fn(),
}))

import { createOnlineBackup, zipBackupFiles } from './backupService'

const ok = (data) => Promise.resolve({ data, error: null })

describe('createOnlineBackup', () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
  })

  it('finishes in one call for a small pharmacy', async () => {
    mocks.invoke.mockReturnValueOnce(ok({ done: true, runName: 'run-1', backup: { fileName: 'run-1' } }))
    await expect(createOnlineBackup()).resolves.toEqual({ fileName: 'run-1' })
    expect(mocks.invoke).toHaveBeenCalledTimes(1)
    expect(mocks.invoke.mock.calls[0][1].body).toEqual({ action: 'create_online_backup' })
  })

  it('keeps asking for the next step until the server says it is done, reporting progress', async () => {
    mocks.invoke
      .mockReturnValueOnce(ok({ done: false, runName: 'run-2', progress: { tablesDone: 1, tablesTotal: 50, rowsSaved: 5000 } }))
      .mockReturnValueOnce(ok({ done: false, runName: 'run-2', progress: { tablesDone: 20, tablesTotal: 50, rowsSaved: 90000 } }))
      .mockReturnValueOnce(ok({ done: true, runName: 'run-2', backup: { fileName: 'run-2', isSet: true } }))
    const seen = []
    const backup = await createOnlineBackup({ onProgress: (progress) => seen.push(progress.tablesDone) })
    expect(backup).toEqual({ fileName: 'run-2', isSet: true })
    expect(seen).toEqual([1, 20])
    expect(mocks.invoke.mock.calls.map((call) => call[1].body)).toEqual([
      { action: 'create_online_backup' },
      { action: 'continue_online_backup', runName: 'run-2' },
      { action: 'continue_online_backup', runName: 'run-2' },
    ])
  })

  it('waits and tries again when another step is still running', async () => {
    mocks.invoke
      .mockReturnValueOnce(ok({ done: false, runName: 'run-3', progress: { tablesDone: 0, tablesTotal: 50, rowsSaved: 0 } }))
      .mockReturnValueOnce(ok({ busy: true, done: false, runName: 'run-3' }))
      .mockReturnValueOnce(ok({ done: true, runName: 'run-3', backup: { fileName: 'run-3' } }))
    const wait = vi.fn(() => Promise.resolve())
    await createOnlineBackup({ wait })
    expect(wait).toHaveBeenCalledTimes(1)
  })

  it('shows a server error instead of carrying on', async () => {
    mocks.invoke.mockReturnValueOnce(ok({ error: 'Only admin or super admin users can create online backups.' }))
    await expect(createOnlineBackup()).rejects.toThrow(/Only admin/)
  })
})

describe('zipBackupFiles', () => {
  it('bundles every part file into one zip with the same contents', async () => {
    const bodies = {
      'https://x/manifest': '{"complete":true}',
      'https://x/part1': '{"table":"drugs","rows":[{"id":"a"}]}',
    }
    const fetchFile = vi.fn(async (url) => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new TextEncoder().encode(bodies[url]).buffer,
    }))
    const blob = await zipBackupFiles(
      [
        { name: 'manifest.json', signedUrl: 'https://x/manifest' },
        { name: '00000-drugs.json', signedUrl: 'https://x/part1' },
      ],
      fetchFile
    )

    const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
    expect(Object.keys(files).sort()).toEqual(['00000-drugs.json', 'manifest.json'])
    expect(strFromU8(files['00000-drugs.json'])).toBe(bodies['https://x/part1'])
  })

  it('stops with a clear message when a file cannot be fetched', async () => {
    const fetchFile = vi.fn(async () => ({ ok: false, status: 403, arrayBuffer: async () => new ArrayBuffer(0) }))
    await expect(
      zipBackupFiles([{ name: '00000-drugs.json', signedUrl: 'https://x/part1' }], fetchFile)
    ).rejects.toThrow(/00000-drugs.json.*403/)
  })
})
