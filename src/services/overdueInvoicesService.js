import { supabase } from '../lib/supabase'
import { formatLocalDate } from '../utils/date'

// Facility ids with how many of their invoices are unpaid and past the due date (super admin only).
export const getOverdueInvoiceCounts = async (today = formatLocalDate()) => {
  const { data, error } = await supabase.rpc('platform_billing', { p_action: 'list', p_data: {} })
  if (error) throw error

  return (data?.invoices || []).reduce((counts, invoice) => {
    if (!invoice.paid_at && String(invoice.due_on || '') < today) {
      counts[invoice.organization_id] = (counts[invoice.organization_id] || 0) + 1
    }
    return counts
  }, {})
}
