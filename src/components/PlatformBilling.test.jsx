import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import PlatformBilling from './PlatformBilling'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../lib/supabase', () => ({ supabase: { rpc: vi.fn() } }))
const data = {
 recipient: { number: '0247654381', name: 'David Selorm Gabion' },
 facilities: [{ id: 'org', name: 'Test Pharmacy', amount: 250, starts_on: '2026-10-01', due_day: 5 }],
 invoices: [{ id: 'invoice', organization_id: 'org', facility: 'Test Pharmacy', period: '2026-10-01', due_on: '2026-10-05', amount: 250, paid_at: null }],
 payments: []
}
beforeEach(() => { vi.clearAllMocks(); useAuth.mockReturnValue({ role: 'super_admin' }); supabase.rpc.mockResolvedValue({ data }) })
async function open() { render(<PlatformBilling />); await screen.findByText(/GHS 250.00 outstanding/); fireEvent.click(screen.getByRole('button', { name: 'View billing / Pay' })) }
describe('billing panel', () => {
 it('submits historical receipt details to the protected history endpoint', async () => {
  await open()
  fireEvent.change(screen.getByLabelText('Facility'), { target: { value: 'org' } })
  fireEvent.click(screen.getByText(/More ways to record money/))
  fireEvent.click(screen.getByText('Record a payment already received'))
  fireEvent.change(screen.getByLabelText('First year covered'), { target: { value: '2020' } })
  fireEvent.change(screen.getByLabelText('First month covered'), { target: { value: '01' } })
  fireEvent.change(screen.getByLabelText('Number of months covered'), { target: { value: '3' } })
  fireEvent.change(screen.getByLabelText('Amount paid per month (GHS)'), { target: { value: '100' } })
  fireEvent.change(screen.getByLabelText('Payment received on'), { target: { value: '2020-01-05' } })
  fireEvent.change(screen.getByLabelText('Transaction or receipt reference'), { target: { value: 'OLD-1234' } })
  fireEvent.change(screen.getByLabelText('Verification note'), { target: { value: 'Matched statement' } })
  fireEvent.click(screen.getByRole('checkbox', { name: /I verified this receipt/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Record confirmed payment' }))
  await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('platform_billing_record_history', { p_data: { organization_id: 'org', first_month: '2020-01-01', months: 3, monthly_amount: '100', received_on: '2020-01-05', reference: 'OLD-1234', note: 'Matched statement' } }))
  expect(await screen.findByText(/Payment recorded successfully/)).toBeVisible()
  expect(screen.getByRole('button', { name: 'Payment recorded' })).toBeDisabled()
 })
 it('records one receipt for several ticked unpaid months in one save', async () => {
  const two = { ...data, invoices: [...data.invoices, { id: 'invoice2', organization_id: 'org', facility: 'Test Pharmacy', period: '2026-11-01', due_on: '2026-11-05', amount: 250, paid_at: null }] }
  supabase.rpc.mockResolvedValue({ data: two })
  render(<PlatformBilling />); await screen.findByText(/GHS 500.00 outstanding/)
  fireEvent.click(screen.getByRole('button', { name: 'View billing / Pay' }))
  fireEvent.change(screen.getByLabelText('Facility'), { target: { value: 'org' } })
  fireEvent.click(screen.getByRole('button', { name: 'Tick all unpaid' }))
  expect(screen.getByText(/Combined total:/).textContent).toContain('GHS 500.00')
  const form = screen.getByText('Save payment for 2 invoice(s)').closest('form')
  fireEvent.change(form.querySelector('[name=received_on]'), { target: { value: '2026-11-06' } })
  fireEvent.change(form.querySelector('[name=reference]'), { target: { value: 'CHQ-9999' } })
  fireEvent.change(form.querySelector('[name=note]'), { target: { value: 'Cheque seen' } })
  fireEvent.click(form.querySelector('input[type=checkbox][required]'))
  fireEvent.click(screen.getByRole('button', { name: 'Save payment for 2 invoice(s)' }))
  await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('platform_billing_receive_invoices', { p_data: { invoices: [{ invoice_id: 'invoice', expected_amount: 250 }, { invoice_id: 'invoice2', expected_amount: 250 }], received_on: '2026-11-06', reference: 'CHQ-9999', note: 'Cheque seen' } }))
 })
 it('explains a reused receipt number beside the invoice instead of showing database wording', async () => {
  supabase.rpc.mockImplementation(async name => name === 'platform_billing_receive_invoice'
   ? { error: { code: '23505', message: 'duplicate key value violates unique constraint "platform_subscription_payments_transaction_reference_key"' } }
   : { data })
  await open()
  fireEvent.click(screen.getByText('Record received payment'))
  fireEvent.change(screen.getByLabelText('Actual payment date'), { target: { value: '2026-10-05' } })
  fireEvent.change(screen.getByLabelText('Receipt / cheque number'), { target: { value: 'CHQ-1234' } })
  fireEvent.change(screen.getByLabelText('Payment verification note'), { target: { value: 'Cheque seen' } })
  fireEvent.click(screen.getByRole('checkbox', { name: /I verified that this payment/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Save received payment' }))
  const invoice = screen.getByRole('article')
  await waitFor(() => expect(invoice).toHaveTextContent('This receipt number has already been used'))
  expect(screen.queryByText(/duplicate key/)).not.toBeInTheDocument()
 })
 it('records an advance payment for months that have no invoice yet', async () => {
  await open()
  fireEvent.change(screen.getByLabelText('Facility'), { target: { value: 'org' } })
  fireEvent.click(screen.getByText(/Pay ahead \(months that have no invoice yet\)/))
  fireEvent.change(screen.getByLabelText('Months paid in advance'), { target: { value: '2' } })
  expect(screen.getByText(/Advance total:/).textContent).toContain('GHS 500.00')
  fireEvent.change(screen.getByLabelText('Date money was received', { selector: '[name=advance_received_on]' }), { target: { value: '2026-11-06' } })
  fireEvent.change(screen.getByLabelText('Advance receipt or cheque number'), { target: { value: 'CHQ-7777' } })
  fireEvent.change(screen.getByLabelText('Verification note for the advance payment'), { target: { value: 'Cheque seen' } })
  fireEvent.click(screen.getByRole('checkbox', { name: /I verified that this advance payment/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Save advance payment for 2 month(s)' }))
  await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('platform_billing_prepay', { p_data: { organization_id: 'org', months: 2, received_on: '2026-11-06', reference: 'CHQ-7777', note: 'Cheque seen' } }))
 })
 it('offers a visible month calendar and submits the chosen month', async () => {
  supabase.rpc.mockResolvedValue({ data: { ...data, facilities: [{ id: 'org', name: 'Test Pharmacy' }] } })
  await open()
  fireEvent.change(screen.getByLabelText('Facility'), { target: { value: 'org' } })
  const nextYear = new Date().getUTCFullYear() + 1
  fireEvent.change(screen.getByLabelText('Year'), { target: { value: String(nextYear) } })
  fireEvent.click(screen.getByRole('button', { name: `January ${nextYear}` }))
  expect(screen.getByRole('button', { name: `January ${nextYear}` })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.change(screen.getByLabelText('Monthly amount (GHS)'), { target: { value: '200' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save monthly charge' }))
  await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('platform_billing', expect.objectContaining({ p_action: 'set_plan', p_data: expect.objectContaining({ starts_on: `${nextYear}-01-01`, amount: '200' }) })))
 })
 it('loads the selected facility plan and saves its charge', async () => {
  await open()
  fireEvent.change(screen.getByLabelText('Facility'), { target: { value: 'org' } })
  expect(screen.getByLabelText('Monthly amount (GHS)')).toHaveValue(250)
  expect(screen.getByLabelText('Due day (1-28)')).toHaveValue(5)
  fireEvent.click(screen.getByRole('button', { name: 'Save monthly charge' }))
  await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('platform_billing', expect.objectContaining({ p_action: 'set_plan', p_data: expect.objectContaining({ organization_id: 'org', amount: '250', due_day: 5 }) })))
 })
 it('shows MoMo instructions and prevents another submission while pending', async () => {
  useAuth.mockReturnValue({ role: 'admin' })
  supabase.rpc.mockResolvedValue({ data: { ...data, payments: [{ id: 'p', invoice_id: 'invoice', amount: 250, status: 'pending', transaction_reference: 'MOMO123' }] } })
  await open()
  expect(screen.getByText('0247654381')).toBeInTheDocument()
  expect(screen.getByText('David Selorm Gabion')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /I have paid/ })).not.toBeInTheDocument()
  expect(screen.getByText(/Do not pay this invoice again/)).toBeInTheDocument()
 })
 it('filters paid invoices without hiding the billing controls', async () => {
  await open()
  fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'paid' } })
  expect(screen.getByText('No invoices to show')).toBeInTheDocument()
  expect(screen.getByLabelText('Facility')).toBeVisible()
 })
 it('does not load billing for non-admin staff', () => {
  useAuth.mockReturnValue({ role: 'pharmacist' })
  render(<PlatformBilling />)
  expect(supabase.rpc).not.toHaveBeenCalled()
  expect(screen.queryByRole('region', { name: 'Subscription billing' })).not.toBeInTheDocument()
 })
})

it('offers payment entry for an existing onboarding invoice instead of a disabled creation form', async () => {
 supabase.rpc.mockResolvedValue({ data: { ...data, invoices: [{ ...data.invoices[0], kind: 'onboarding', amount: 3000 }] } })
 render(<PlatformBilling />)
 await screen.findByText(/GHS 3000.00 outstanding/)
 fireEvent.click(screen.getByRole('button', { name: 'View billing / Pay' }))
 fireEvent.change(screen.getByLabelText('Facility'), { target: { value: 'org' } })
 fireEvent.click(screen.getByText(/More ways to record money/))
 fireEvent.click(screen.getByText('Record one-time onboarding fee'))
 expect(screen.getByText(/An onboarding invoice already exists/)).toBeVisible()
 expect(screen.queryByRole('button', { name: 'Save onboarding fee' })).not.toBeInTheDocument()
 fireEvent.click(screen.getByText('Record received payment'))
 fireEvent.change(screen.getByLabelText('Actual payment date'), { target: { value: '2020-01-06' } })
 fireEvent.change(screen.getByLabelText('Receipt / cheque number'), { target: { value: '832647' } })
 fireEvent.change(screen.getByLabelText('Payment verification note'), { target: { value: 'Received through cheque' } })
 fireEvent.click(screen.getByRole('checkbox', { name: 'I verified that this payment was received.' }))
 fireEvent.click(screen.getByRole('button', { name: 'Save received payment' }))
 await waitFor(() => expect(supabase.rpc).toHaveBeenCalledWith('platform_billing_receive_invoice', { p_data: { invoice_id: 'invoice', expected_amount: 3000, received_on: '2020-01-06', reference: '832647', note: 'Received through cheque' } }))
})
