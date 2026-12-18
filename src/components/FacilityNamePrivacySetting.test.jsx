import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const { auth, notify, getNhiaApiSettings, saveFacilityNamePrivacy, isServedByOfflineServer } = vi.hoisted(() => ({
  auth: { role: 'pharmacist', organization: { id: 'org-1', can_use_nhis: true } },
  notify: vi.fn(),
  getNhiaApiSettings: vi.fn(),
  saveFacilityNamePrivacy: vi.fn(),
  isServedByOfflineServer: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../context/NotificationContext', () => ({ useNotification: () => ({ notify }) }))
vi.mock('../services/nhisService', () => ({ getNhiaApiSettings }))
vi.mock('../services/facilityNamePrivacyService', () => ({ saveFacilityNamePrivacy }))
vi.mock('../services/branchServerApi', () => ({ isServedByOfflineServer }))

import FacilityNamePrivacySetting from './FacilityNamePrivacySetting'

describe('FacilityNamePrivacySetting', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.role = 'pharmacist'
    auth.organization = { id: 'org-1', can_use_nhis: true }
    isServedByOfflineServer.mockReturnValue(false)
    getNhiaApiSettings.mockResolvedValue({ hideFacilityNameInRefillAlerts: false })
  })

  it.each(['admin', 'pharmacist'])('shows the tick-box to a %s', async (role) => {
    auth.role = role
    render(<FacilityNamePrivacySetting />)
    const box = await screen.findByLabelText('Keep my pharmacy name private in refill alerts')
    await waitFor(() => expect(box).not.toBeDisabled())
    expect(box).not.toBeChecked()
  })

  it.each(['cashier', 'assistant', 'billing', 'claims_officer'])('hides it from a %s', (role) => {
    auth.role = role
    const { container } = render(<FacilityNamePrivacySetting />)
    expect(container).toBeEmptyDOMElement()
    expect(getNhiaApiSettings).not.toHaveBeenCalled()
  })

  it('hides it when the pharmacy does not use NHIS', () => {
    auth.organization = { id: 'org-1', can_use_nhis: false }
    const { container } = render(<FacilityNamePrivacySetting />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the saved choice', async () => {
    getNhiaApiSettings.mockResolvedValue({ hideFacilityNameInRefillAlerts: true })
    render(<FacilityNamePrivacySetting />)
    await waitFor(() => expect(screen.getByLabelText('Keep my pharmacy name private in refill alerts')).toBeChecked())
  })

  it('saves the new choice and tells the user', async () => {
    saveFacilityNamePrivacy.mockResolvedValue({ hideFacilityNameInRefillAlerts: true })
    render(<FacilityNamePrivacySetting />)
    const box = await screen.findByLabelText('Keep my pharmacy name private in refill alerts')
    await waitFor(() => expect(box).not.toBeDisabled())

    fireEvent.click(box)

    await waitFor(() => expect(box).toBeChecked())
    expect(saveFacilityNamePrivacy).toHaveBeenCalledWith({ organizationId: 'org-1', hideFacilityNameInRefillAlerts: true })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('private in refill alerts'), 'success')
  })

  it('keeps the old value and shows the error when saving fails', async () => {
    saveFacilityNamePrivacy.mockRejectedValue(new Error('Only an admin or pharmacist can change the pharmacy name privacy setting.'))
    render(<FacilityNamePrivacySetting />)
    const box = await screen.findByLabelText('Keep my pharmacy name private in refill alerts')
    await waitFor(() => expect(box).not.toBeDisabled())

    fireEvent.click(box)

    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringContaining('Only an admin or pharmacist'), 'error'))
    expect(box).not.toBeChecked()
  })

  it('is read-only on an offline server', async () => {
    isServedByOfflineServer.mockReturnValue(true)
    render(<FacilityNamePrivacySetting />)
    expect(await screen.findByLabelText('Keep my pharmacy name private in refill alerts')).toBeDisabled()
    expect(screen.getByText(/changed online/i)).toBeInTheDocument()
    expect(getNhiaApiSettings).not.toHaveBeenCalled()
  })
})
