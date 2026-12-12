import { supabase } from '../lib/supabase'

// EPHARM-003: orders placed with this pharmacy (online customers or other pharmacies) that no pharmacist has
// looked at yet. Counts only; any failure gives zero so the notification bell never breaks.
export const countNewEpharmacyOrders = async (organizationId) => {
  if (!organizationId) return 0
  try {
    const { count, error } = await supabase
      .from('epharmacy_orders')
      .select('id', { count: 'exact', head: true })
      .eq('seller_organization_id', organizationId)
      .eq('status', 'pending_review')
    return error ? 0 : count || 0
  } catch {
    return 0
  }
}
