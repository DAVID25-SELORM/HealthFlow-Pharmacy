import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const state = { rows: [], queryError: null, uploadError: null, rpcError: null }
  const calls = { filters: [], upload: null, remove: null, rpc: null }
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn((...args) => { calls.filters.push(['eq', ...args]); return query }),
    is: vi.fn((...args) => { calls.filters.push(['is', ...args]); return query }),
    or: vi.fn((...args) => { calls.filters.push(['or', ...args]); return query }),
    order: vi.fn(() => query),
    limit: vi.fn(async () => ({ data: state.rows, error: state.queryError })),
  }
  const bucket = {
    upload: vi.fn(async (...args) => { calls.upload = args; return { error: state.uploadError } }),
    remove: vi.fn(async (...args) => { calls.remove = args; return { error: null } }),
  }
  const supabase = {
    from: vi.fn(() => query),
    storage: { from: vi.fn(() => bucket) },
    rpc: vi.fn(async (...args) => { calls.rpc = args; return { data: { audit_rows: 6 }, error: state.rpcError } }),
  }
  return { state, calls, supabase, bucket }
})

vi.mock('../lib/supabase', () => ({
  supabase: mocks.supabase,
  ensureFreshSupabaseSessionBeforeWrite: vi.fn(async () => {}),
  withStorageUploadSession: vi.fn(async (fn) => fn()),
}))

import {
  attachScanToClaim,
  describeAttachError,
  findClaimsWithAttachmentByCcc,
  findClaimsWithoutAttachmentByCcc,
  getScanFileProblem,
  normalizeCcc,
} from './nhisScanAttachService'

const claim = { id: 'claim-1', organization_id: 'org-1', updated_at: '2026-11-05T10:00:00Z', service_date_from: '2026-11-05' }
const pdf = (over = {}) => {
  const file = new File(['%PDF-1.4 test'], 'NOV_0001.pdf', { type: 'application/pdf' })
  return Object.defineProperty(file, 'size', { value: over.size ?? 400000 })
}

describe('nhisScanAttachService', () => {
  beforeEach(() => {
    mocks.state.rows = []
    mocks.state.queryError = null
    mocks.state.uploadError = null
    mocks.state.rpcError = null
    mocks.calls.filters = []
    mocks.calls.upload = mocks.calls.remove = mocks.calls.rpc = null
    mocks.bucket.upload.mockClear(); mocks.bucket.remove.mockClear(); mocks.supabase.rpc.mockClear()
  })

  it('keeps only the digits of a typed CCC', () => {
    expect(normalizeCcc(' 45-756 ')).toBe('45756')
    expect(normalizeCcc('')).toBe('')
  })

  it('accepts PDF/JPEG/PNG up to 3 MB and explains anything else', () => {
    expect(getScanFileProblem(pdf())).toBe('')
    expect(getScanFileProblem(pdf({ size: 3 * 1024 * 1024 }))).toBe('')
    expect(getScanFileProblem(pdf({ size: 3 * 1024 * 1024 + 1 }))).toMatch(/3 MB/)
    expect(getScanFileProblem(pdf({ size: 0 }))).toMatch(/empty/)
    expect(getScanFileProblem(new File(['x'], 'a.zip', { type: 'application/zip' }))).toMatch(/PDF, JPEG or PNG/)
    expect(getScanFileProblem(null)).toMatch(/No file/)
  })

  it('searches only claims with this CCC that have no attachment of any kind', async () => {
    mocks.state.rows = [{ id: 'a', status: 'served' }, { id: 'b', status: 'cancelled' }]
    const rows = await findClaimsWithoutAttachmentByCcc('45756')
    expect(rows.map((row) => row.id)).toEqual(['a'])
    expect(mocks.calls.filters).toEqual([
      ['eq', 'ccc_no', '45756'],
      ['is', 'prescription_file_url', null],
      ['is', 'prescription_file_path', null],
      ['is', 'claimit_attachment_base64', null],
    ])
    expect(await findClaimsWithoutAttachmentByCcc('')).toEqual([])
  })

  it('finds claims with this CCC that already carry an attachment, to explain an empty result', async () => {
    mocks.state.rows = [{ id: 'a', status: 'served' }, { id: 'b', status: 'cancelled' }]
    const rows = await findClaimsWithAttachmentByCcc('45756')
    expect(rows.map((row) => row.id)).toEqual(['a'])
    expect(mocks.calls.filters).toEqual([
      ['eq', 'ccc_no', '45756'],
      ['or', 'prescription_file_url.not.is.null,prescription_file_path.not.is.null,claimit_attachment_base64.not.is.null'],
    ])
    expect(await findClaimsWithAttachmentByCcc('')).toEqual([])
  })

  it('uploads under organization/month/claim and saves with the narrow action, without a base64 copy', async () => {
    await attachScanToClaim({ file: pdf(), claim, organizationId: 'org-1' })
    const [path, , options] = mocks.calls.upload
    expect(path).toMatch(/^org-1\/2026-11\/claim-1\/\d+-NOV_0001\.pdf$/)
    expect(options).toMatchObject({ contentType: 'application/pdf', upsert: false })
    const [fn, args] = mocks.calls.rpc
    expect(fn).toBe('attach_nhis_claim_prescription_privileged')
    expect(args).toEqual({
      p_claim_id: 'claim-1', p_file_path: path, p_file_name: 'NOV_0001.pdf',
      p_file_type: 'application/pdf', p_file_size: 400000, p_expected_updated_at: '2026-11-05T10:00:00Z',
    })
    expect(JSON.stringify(args)).not.toMatch(/base64/i)
  })

  it('removes the uploaded copy when the save is refused, and reports the refusal', async () => {
    mocks.state.rpcError = { code: '55000', message: 'This claim already has an attachment. It was not replaced.' }
    await expect(attachScanToClaim({ file: pdf(), claim, organizationId: 'org-1' })).rejects.toMatchObject({ code: '55000' })
    expect(mocks.bucket.remove).toHaveBeenCalledTimes(1)
    expect(mocks.calls.remove[0]).toEqual([mocks.calls.upload[0]])
  })

  it('never calls the save when the upload fails or the file is not allowed', async () => {
    mocks.state.uploadError = { message: 'storage down' }
    await expect(attachScanToClaim({ file: pdf(), claim, organizationId: 'org-1' })).rejects.toMatchObject({ message: 'storage down' })
    expect(mocks.supabase.rpc).not.toHaveBeenCalled()
    await expect(attachScanToClaim({ file: pdf({ size: 4 * 1024 * 1024 }), claim, organizationId: 'org-1' })).rejects.toThrow(/3 MB/)
    await expect(attachScanToClaim({ file: pdf(), claim: { id: 'x' }, organizationId: 'org-1' })).rejects.toThrow(/Choose the claim/)
  })

  it('turns server errors into plain language', () => {
    expect(describeAttachError({ code: '40001', message: 'x' })).toMatch(/Someone changed this claim/)
    expect(describeAttachError({ message: 'This claim already has an attachment.' })).toMatch(/left as it is/)
    expect(describeAttachError({ message: 'Only an Admin or Claims Officer can attach a prescription to a claim.' })).toMatch(/Only an Admin/)
    expect(describeAttachError({ message: 'Could not find the function public.attach_nhis_claim_prescription_privileged in the schema cache' })).toMatch(/not available on the server yet/)
    expect(describeAttachError({ message: 'Your session has expired. Please sign in again' })).toMatch(/signed out/)
  })
})
