import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const { auth, notify, getNhiaApiSettings, saveClaimExportSetting, isServedByOfflineServer } = vi.hoisted(() => ({
  auth: { role: 'pharmacist', organization: { id: 'org-1', can_use_nhis: true } },
  notify: vi.fn(),
  getNhiaApiSettings: vi.fn(),
  saveClaimExportSetting: vi.fn(),
  isServedByOfflineServer: vi.fn(),
}))

vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }))
vi.mock('../context/NotificationContext', () => ({ useNotification: () => ({ notify }) }))
vi.mock('../services/nhisService', () => ({ getNhiaApiSettings }))
vi.mock('../services/claimExportSettingsService', () => ({ saveClaimExportSetting }))
vi.mock('../services/branchServerApi', () => ({ isServedByOfflineServer }))

import ClaimExportSetting from './ClaimExportSetting'

describe('ClaimExportSetting', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    auth.role = 'pharmacist'
    auth.organization = { id: 'org-1', can_use_nhis: true }
    isServedByOfflineServer.mockReturnValue(false)
    getNhiaApiSettings.mockResolvedValue({ exportWithoutPrescriptionAttachments: false })
  })

  it.each(['admin', 'pharmacist'])('shows the tick-box to a %s', async (role) => {
    auth.role = role
    render(<ClaimExportSetting />)
    const box = await screen.findByLabelText('Export claims without prescription files')
    await waitFor(() => expect(box).not.toBeDisabled())
    expect(box).not.toBeChecked()
  })

  it.each(['cashier', 'assistant', 'billing', 'claims_officer'])('hides it from a %s', (role) => {
    auth.role = role
    const { container } = render(<ClaimExportSetting />)
    expect(container).toBeEmptyDOMElement()
    expect(getNhiaApiSettings).not.toHaveBeenCalled()
  })

  it('hides it when the pharmacy does not use NHIS', () => {
    auth.organization = { id: 'org-1', can_use_nhis: false }
    const { container } = render(<ClaimExportSetting />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows the saved choice', async () => {
    getNhiaApiSettings.mockResolvedValue({ exportWithoutPrescriptionAttachments: true })
    render(<ClaimExportSetting />)
    await waitFor(() => expect(screen.getByLabelText('Export claims without prescription files')).toBeChecked())
  })

  it('saves the new choice and tells the user', async () => {
    saveClaimExportSetting.mockResolvedValue({ exportWithoutPrescriptionAttachments: true })
    render(<ClaimExportSetting />)
    const box = await screen.findByLabelText('Export claims without prescription files')
    await waitFor(() => expect(box).not.toBeDisabled())

    fireEvent.click(box)

    await waitFor(() => expect(box).toBeChecked())
    expect(saveClaimExportSetting).toHaveBeenCalledWith({ organizationId: 'org-1', exportWithoutPrescriptionAttachments: true })
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('without prescription files'), 'success')
  })

  it('keeps the old value and shows the error when saving fails', async () => {
    saveClaimExportSetting.mockRejectedValue(new Error('Only an admin or pharmacist can change the claim export setting.'))
    render(<ClaimExportSetting />)
    const box = await screen.findByLabelText('Export claims without prescription files')
    await waitFor(() => expect(box).not.toBeDisabled())

    fireEvent.click(box)

    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.stringContaining('Only an admin or pharmacist'), 'error'))
    expect(box).not.toBeChecked()
  })

  it('is read-only on an offline server', async () => {
    isServedByOfflineServer.mockReturnValue(true)
    render(<ClaimExportSetting />)
    expect(await screen.findByLabelText('Export claims without prescription files')).toBeDisabled()
    expect(screen.getByText(/changed online/i)).toBeInTheDocument()
    expect(getNhiaApiSettings).not.toHaveBeenCalled()
  })
})
