import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ session: { user: { id: 'u1' } }, signOut: vi.fn() }))
const service = vi.hoisted(() => ({
  getTwoStepStatus: vi.fn(),
  listTwoStepFactors: vi.fn(),
  verifyTwoStepCode: vi.fn(),
}))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../../services/twoStepService', async () => {
  const actual = await vi.importActual('../../services/twoStepService')
  return { ...actual, ...service }
})

import TwoStepGate from './TwoStepGate'

describe('AUTH-006: two-step sign-in gate', () => {
  beforeEach(() => {
    Object.values(service).forEach((fn) => fn.mockReset())
    auth.session = { user: { id: 'u1' } }
  })

  it('shows the workspace straight away when two-step is off', async () => {
    service.getTwoStepStatus.mockResolvedValue({ needsCode: false, isOn: false })
    render(<TwoStepGate>Workspace</TwoStepGate>)
    expect(await screen.findByText('Workspace')).toBeInTheDocument()
  })

  it('hides the workspace until the right code is entered', async () => {
    service.getTwoStepStatus.mockResolvedValue({ needsCode: true, isOn: true })
    service.listTwoStepFactors.mockResolvedValue([{ id: 'f1' }])
    service.verifyTwoStepCode.mockRejectedValueOnce(new Error('Invalid TOTP code entered')).mockResolvedValueOnce(true)
    render(<TwoStepGate>Workspace</TwoStepGate>)

    const input = await screen.findByLabelText('6-digit code')
    expect(screen.queryByText('Workspace')).not.toBeInTheDocument()
    fireEvent.change(input, { target: { value: '000000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('did not work')
    expect(screen.queryByText('Workspace')).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(screen.getByText('Workspace')).toBeInTheDocument())
    expect(service.verifyTwoStepCode).toHaveBeenLastCalledWith({ factorId: 'f1', code: '123456' })
  })

  it('lets someone sign out from the code screen', async () => {
    service.getTwoStepStatus.mockResolvedValue({ needsCode: true, isOn: true })
    service.listTwoStepFactors.mockResolvedValue([{ id: 'f1' }])
    render(<TwoStepGate>Workspace</TwoStepGate>)
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(auth.signOut).toHaveBeenCalled()
  })

  it('does not lock anyone out when the check cannot be completed', async () => {
    service.getTwoStepStatus.mockRejectedValue(new Error('network down'))
    render(<TwoStepGate>Workspace</TwoStepGate>)
    expect(await screen.findByText('Workspace')).toBeInTheDocument()
  })

  it('does not ask for a code on an offline branch session', () => {
    auth.session = { offline: true, user: { id: 'u1' } }
    render(<TwoStepGate>Workspace</TwoStepGate>)
    expect(screen.getByText('Workspace')).toBeInTheDocument()
    expect(service.getTwoStepStatus).not.toHaveBeenCalled()
  })
})
