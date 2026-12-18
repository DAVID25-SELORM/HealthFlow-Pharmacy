import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi, describe, it, expect } from 'vitest'
import BillingUsage from './BillingUsage'
import { supabase } from '../lib/supabase'
vi.mock('../lib/supabase', () => ({ supabase: { rpc: vi.fn() } }))

describe('facility size view', () => {
  it('loads the previous month read-only and shows a suggested charge beside the current one', async () => {
    supabase.rpc.mockResolvedValue({ data: { facilities: [{ id: 'a', name: 'Test Pharmacy', branches: 2, staff: 4, sales: 300, sales_value: 9000, claims: 20, claims_value: 4000, current_amount: 200 }] } })
    const { container } = render(<BillingUsage />)
    const details = container.querySelector('details'); details.open = true
    fireEvent(details, new Event('toggle'))
    await waitFor(() => expect(screen.getByText('Test Pharmacy')).toBeInTheDocument())
    expect(supabase.rpc).toHaveBeenCalledWith('platform_billing_usage', { p_data: { month: expect.stringMatching(/^\d{4}-\d{2}-01$/) } })
    // 150 + 1*50 + 1*10 + 3*5 + 2*5 = 235
    expect(screen.getByText('GHS 235.00')).toBeInTheDocument()
    expect(screen.getByText('+GHS 35.00')).toBeInTheDocument()
  })
})
