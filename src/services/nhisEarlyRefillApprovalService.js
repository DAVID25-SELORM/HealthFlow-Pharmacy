// NHIS-010: the two cloud calls behind allowing an early refill while serving. Kept apart from nhisService.js.
import { supabase } from '../lib/supabase'

const text = (value) => String(value ?? '').trim()

const toParams = (supply = {}) => ({
  p_member_no: text(supply.memberNo) || null,
  p_hin: text(supply.hin) || null,
  p_medicine_code: text(supply.medicineCode).toUpperCase(),
  p_dispensing_date: supply.dispensingDate || null,
  p_quantity: Number(supply.quantity) || 0,
  p_dose: text(supply.dose) || null,
  p_frequency: text(supply.frequency) || null,
  p_duration: text(supply.duration) || null,
  p_current_claim_id: supply.claimId || null,
})

// The app can be updated before the database change is applied. Until then nothing can be approved.
export const isNhisEarlyRefillNotInstalled = (error) =>
  ['PGRST202', '42883'].includes(String(error?.code || '')) ||
  /could not find the function|function .* does not exist/i.test(String(error?.message || ''))

export const getNhisEarlyRefillStatus = async (supply) => {
  const { data, error } = await supabase.rpc('get_nhis_early_refill_status', toParams(supply))
  if (error) {
    if (isNhisEarlyRefillNotInstalled(error)) return { available: false, approved: false }
    throw error
  }
  return { available: true, approved: data?.approved === true }
}

export const approveNhisEarlyRefill = async (supply, { reasonCode, reasonNote = '', prescriberConfirmed = false } = {}) => {
  const { data, error } = await supabase.rpc('approve_nhis_early_refill', {
    ...toParams(supply),
    p_reason_code: reasonCode || null,
    p_reason_note: text(reasonNote) || null,
    p_prescriber_confirmed: prescriberConfirmed === true,
  })
  if (error) throw error
  return data
}
