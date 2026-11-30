// NHIS-010: the dialog and the decision to show it, with the two cloud calls replaced. All data is invented.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
vi.mock('../lib/supabase', () => ({ supabase: { rpc: (...args) => rpc(...args) } }))

const { useNhisEarlyRefillClearance } = await import('../hooks/useNhisEarlyRefillClearance')
const { NHIS_EARLY_REFILL_MESSAGES, NHIS_EARLY_REFILL_REASONS, assessNhisEarlyRefillAlerts, canApproveNhisEarlyRefill } =
  await import('../utils/nhisEarlyRefillServing')

const warning = (overrides = {}) => ({
  match_type: 'early_refill_review', medicine_code: 'TEST01', medicine_description: 'Test medicine',
  previous_dispensed_date: '2030-03-01', coverage_end_date: '2030-03-30', remaining_days: 20,
  source_label: 'Test facility', risk_reasons: [], ...overrides,
})
const fromElsewhere = () => warning({ risk_reasons: ['Previous supply was recorded by another participating facility.'] })

const supply = {
  memberNo: 'TEST-MEMBER-1', hin: '', medicineCode: 'test01', medicineDescription: 'Test medicine',
  dispensingDate: '2030-03-10', quantity: 30, dose: '1', frequency: 'daily', duration: '30 days', claimId: null,
}

let clearance
const Harness = ({ canApprove }) => {
  const { requestEarlyRefillClearance, earlyRefillDialog } = useNhisEarlyRefillClearance({ canApprove })
  clearance = requestEarlyRefillClearance
  return <>{earlyRefillDialog}</>
}

// What the database answers: `status` for the question, `approve` for the approval.
const database = ({ approved = false, statusError = null, approveError = null } = {}) => {
  rpc.mockImplementation(async (name) => {
    if (name === 'get_nhis_early_refill_status') {
      return statusError ? { data: null, error: statusError } : { data: { approved }, error: null }
    }
    return approveError ? { data: null, error: approveError } : { data: { id: 'test-approval' }, error: null }
  })
}
const approveCalls = () => rpc.mock.calls.filter(([name]) => name === 'approve_nhis_early_refill')

const start = async ({ canApprove = true, alerts = [warning()] } = {}) => {
  const view = render(<Harness canApprove={canApprove} />)
  const outcome = { value: undefined }
  await act(async () => { clearance({ alerts, supply }).then((value) => { outcome.value = value }) })
  return { outcome, view }
}

const choose = (value) => fireEvent.change(screen.getByLabelText('Reason'), { target: { value } })
const allow = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Allow early refill' })) })
}

beforeEach(() => {
  rpc.mockReset()
  database()
})

describe('allowing an early refill while serving', () => {
  it('shows what the patient already has and records the chosen reason', async () => {
    const { outcome } = await start()
    expect(screen.getByRole('dialog', { name: 'Allow an early refill?' }).textContent)
      .toContain('covers until')
    expect(screen.getByRole('dialog').textContent).toContain('20 day(s) left')
    expect([...screen.getByLabelText('Reason').options].map((option) => option.value))
      .toEqual(['', ...NHIS_EARLY_REFILL_REASONS.map((reason) => reason.value)])
    choose('patient_travelling')
    await allow()
    expect(outcome.value).toEqual({ cleared: true, outcome: 'approved', message: '' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(approveCalls()).toEqual([['approve_nhis_early_refill', {
      p_member_no: 'TEST-MEMBER-1', p_hin: null, p_medicine_code: 'TEST01', p_dispensing_date: '2030-03-10',
      p_quantity: 30, p_dose: '1', p_frequency: 'daily', p_duration: '30 days', p_current_claim_id: null,
      p_reason_code: 'patient_travelling', p_reason_note: null, p_prescriber_confirmed: false,
    }]])
  })

  it('will not save without a reason, or without words for "other"', async () => {
    await start()
    await allow()
    expect(screen.getByRole('alert').textContent).toBe('Choose the reason.')
    choose('other')
    await allow()
    expect(screen.getByRole('alert').textContent).toBe('Write the reason.')
    expect(approveCalls()).toEqual([])
    fireEvent.change(screen.getByLabelText('Write the reason'), { target: { value: 'Invented reason' } })
    await allow()
    expect(approveCalls()[0][1]).toMatchObject({ p_reason_code: 'other', p_reason_note: 'Invented reason' })
  })

  it('warns and needs a tick when another pharmacy supplied the medicine', async () => {
    await start({ alerts: [fromElsewhere()] })
    expect(screen.getByText('Another pharmacy supplied this medicine.')).toBeTruthy()
    choose('prescriber_requested')
    await allow()
    expect(screen.getByRole('alert').textContent).toContain('Tick the box')
    expect(approveCalls()).toEqual([])
    fireEvent.click(screen.getByRole('checkbox'))
    await allow()
    expect(approveCalls()[0][1].p_prescriber_confirmed).toBe(true)
  })

  it('shows no tick box for your own earlier supply', async () => {
    await start()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('stays open and says why when the database refuses, so nothing is served', async () => {
    database({ approveError: { message: 'Only a pharmacist, an administrator or a claims officer can approve an early refill.' } })
    const { outcome } = await start()
    choose('prescriber_requested')
    await allow()
    expect(screen.getByRole('alert').textContent).toContain('Only a pharmacist')
    expect(screen.getByRole('button', { name: 'Allow early refill' }).disabled).toBe(false)
    expect(outcome.value).toBeUndefined()
  })

  it.each([
    ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
    ['the Escape key', () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })],
  ])('serves nothing after %s', async (_label, close) => {
    const { outcome } = await start()
    await act(async () => { close() })
    expect(outcome.value).toEqual({ cleared: false, outcome: 'cancelled', message: NHIS_EARLY_REFILL_MESSAGES.cancelled })
    expect(approveCalls()).toEqual([])
  })

  it('does not leave a save waiting if the page is closed', async () => {
    const { outcome, view } = await start()
    await act(async () => { view.unmount() })
    expect(outcome.value).toMatchObject({ cleared: false, outcome: 'cancelled' })
  })

  it('does not ask again when it was already allowed, even for other staff', async () => {
    database({ approved: true })
    const { outcome } = await start({ canApprove: false })
    expect(outcome.value).toMatchObject({ cleared: true, outcome: 'approved_already' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('tells other staff who can allow it', async () => {
    const { outcome } = await start({ canApprove: false })
    expect(outcome.value).toEqual({ cleared: false, outcome: 'needs_approver', message: NHIS_EARLY_REFILL_MESSAGES.needsApprover })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each(['partial_previous_supply', 'possible_completion_supply', ''])(
    'never offers it when a warning is "%s"', async (matchType) => {
      const { outcome } = await start({ alerts: [warning(), warning({ match_type: matchType })] })
      expect(outcome.value).toEqual({ cleared: false, outcome: 'blocked', message: NHIS_EARLY_REFILL_MESSAGES.incomplete })
      expect(rpc).not.toHaveBeenCalled()
    },
  )

  it('never offers it when the list of warnings is full', async () => {
    const { outcome } = await start({ alerts: Array.from({ length: 5 }, () => warning()) })
    expect(outcome.value).toMatchObject({ outcome: 'blocked', message: NHIS_EARLY_REFILL_MESSAGES.tooMany })
  })

  it.each([
    ['the database change is not applied yet', { code: 'PGRST202', message: 'Could not find the function public.get_nhis_early_refill_status' }],
    ['the question fails', { code: '500', message: 'Invented failure' }],
  ])('leaves the page to block as it does today when %s', async (_label, statusError) => {
    database({ statusError })
    const { outcome } = await start()
    expect(outcome.value).toEqual({ cleared: false, outcome: 'unavailable', message: '' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('who is offered the dialog', () => {
  it.each([
    ['admin', [], true], ['pharmacist', [], true], ['claims_officer', [], true],
    ['assistant', ['claims_officer'], true], ['Pharmacist', undefined, true],
    ['assistant', [], false], ['billing', ['records_officer'], false], ['', [], false],
  ])('role %s with %j: %s', (role, assigned, expected) => {
    expect(canApproveNhisEarlyRefill(role, assigned)).toBe(expected)
  })

  it('treats no warnings as nothing to allow', () => {
    expect(assessNhisEarlyRefillAlerts([]).allowable).toBe(false)
  })
})
