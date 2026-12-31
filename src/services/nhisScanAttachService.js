import { supabase, ensureFreshSupabaseSessionBeforeWrite, withStorageUploadSession } from '../lib/supabase'

// Bulk "attach scanned prescriptions": find the claim by its CCC, upload the scan, and save it with the
// narrow database action. It never writes the base64 CLAIM-it copy; exports build their link from the file path.

export const SCAN_BUCKET = 'nhis-prescriptions'
export const MAX_SCAN_BYTES = 3 * 1024 * 1024
const ALLOWED_TYPES = ['application/pdf', 'image/jpeg', 'image/png']
const CLAIM_COLUMNS =
  'id, claim_number, ccc_no, service_date_from, surname, other_names, member_no, folder_no, status, updated_at, organization_id'

const clean = (value) => String(value ?? '').trim()

export const normalizeCcc = (value) => clean(value).replace(/\D/g, '')

export const getScanFileType = (file) => {
  const type = clean(file?.type).toLowerCase()
  if (ALLOWED_TYPES.includes(type)) return type
  const name = clean(file?.name).toLowerCase()
  if (name.endsWith('.pdf')) return 'application/pdf'
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg'
  if (name.endsWith('.png')) return 'image/png'
  return ''
}

// Returns a plain-language problem, or '' when the file can be attached.
export const getScanFileProblem = (file) => {
  if (!file) return 'No file selected.'
  if (!getScanFileType(file)) return 'Only PDF, JPEG or PNG files can be attached.'
  const size = Number(file.size || 0)
  if (size < 1) return 'This file is empty.'
  if (size > MAX_SCAN_BYTES) return 'This file is larger than 3 MB. Make it smaller and try again.'
  return ''
}

const sanitizeSegment = (value, fallback) =>
  clean(value)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || fallback

export const getClaimDisplayName = (claim) =>
  [clean(claim?.surname), clean(claim?.other_names)].filter(Boolean).join(' ') || 'Unnamed patient'

// Claims with this CCC that have no attachment yet (the same "missing" rule the NHIS list uses).
export const findClaimsWithoutAttachmentByCcc = async (ccc, { limit = 20 } = {}) => {
  const code = normalizeCcc(ccc)
  if (!code) return []
  if (!supabase) throw new Error('HealthFlow Cloud is not configured.')
  const { data, error } = await supabase
    .from('nhis_claims')
    .select(CLAIM_COLUMNS)
    .eq('ccc_no', code)
    .is('prescription_file_url', null)
    .is('prescription_file_path', null)
    .is('claimit_attachment_base64', null)
    .order('service_date_from', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data || []).filter((claim) => clean(claim.status).toLowerCase() !== 'cancelled')
}

// Claims with this CCC that already carry an attachment (any kind). Used only to explain an empty result:
// it reads a few plain columns, never the attachment itself.
export const findClaimsWithAttachmentByCcc = async (ccc, { limit = 5 } = {}) => {
  const code = normalizeCcc(ccc)
  if (!code) return []
  if (!supabase) throw new Error('HealthFlow Cloud is not configured.')
  const { data, error } = await supabase
    .from('nhis_claims')
    .select('id, claim_number, service_date_from, surname, other_names, status')
    .eq('ccc_no', code)
    .or('prescription_file_url.not.is.null,prescription_file_path.not.is.null,claimit_attachment_base64.not.is.null')
    .order('service_date_from', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data || []).filter((claim) => clean(claim.status).toLowerCase() !== 'cancelled')
}

export const describeAttachError = (error) => {
  const message = clean(error?.message)
  const code = clean(error?.code)
  if (code === '40001' || /modified by another user/i.test(message)) {
    return 'Someone changed this claim while you were working. Search again, then confirm again.'
  }
  if (/already has an attachment/i.test(message)) return 'This claim already has an attachment. It was left as it is.'
  if (/externally submitted|finalized/i.test(message)) return 'This claim was already submitted, so it cannot be changed here.'
  if (/Only an Admin or Claims Officer/i.test(message)) return 'Only an Admin or Claims Officer can attach prescriptions.'
  if (/session has expired|jwt|not authenticated|Authentication is required/i.test(message)) {
    return 'You were signed out. Sign in again, then continue. Nothing was lost.'
  }
  if (/function .*attach_nhis_claim_prescription_privileged|schema cache/i.test(message)) {
    return 'The attach action is not available on the server yet. Ask the administrator to apply the latest database update.'
  }
  return message || 'The scan could not be attached.'
}

// Uploads the file under <organization>/<month>/<claim>/ and saves it on the claim.
// If the save is refused, the uploaded copy is removed so no orphan file is left behind.
export const attachScanToClaim = async ({ file, claim, organizationId }) => {
  const problem = getScanFileProblem(file)
  if (problem) throw new Error(problem)
  if (!claim?.id || !claim?.updated_at) throw new Error('Choose the claim first.')
  const org = clean(organizationId || claim.organization_id)
  if (!org) throw new Error('Your organization could not be found. Reload the page and try again.')
  if (!supabase?.storage) throw new Error('HealthFlow Cloud storage is not configured.')

  const fileType = getScanFileType(file)
  const month = clean(claim.service_date_from).slice(0, 7) || new Date().toISOString().slice(0, 7)
  const safeName = sanitizeSegment(file.name, 'prescription.pdf')
  const path = `${org}/${sanitizeSegment(month, 'unknown-month')}/${claim.id}/${Date.now()}-${safeName}`
  const body = file.type === fileType ? file : file.slice(0, file.size, fileType)

  const { error: uploadError } = await withStorageUploadSession(() =>
    supabase.storage.from(SCAN_BUCKET).upload(path, body, { contentType: fileType, cacheControl: '3600', upsert: false })
  )
  if (uploadError) throw uploadError

  await ensureFreshSupabaseSessionBeforeWrite()
  const { data, error } = await supabase.rpc('attach_nhis_claim_prescription_privileged', {
    p_claim_id: claim.id,
    p_file_path: path,
    p_file_name: clean(file.name) || 'prescription',
    p_file_type: fileType,
    p_file_size: Number(file.size),
    p_expected_updated_at: claim.updated_at,
  })
  if (error) {
    try {
      await supabase.storage.from(SCAN_BUCKET).remove([path])
    } catch {
      // The orphan copy is harmless; the original error is the one to show.
    }
    throw error
  }
  return { path, result: data }
}
