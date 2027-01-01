import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ value: { role: 'admin', organization: { id: 'org-1' }, profile: {} } }))
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth.value }))

const service = vi.hoisted(() => ({
  attachScanToClaim: vi.fn(async () => ({})),
  findClaimsWithoutAttachmentByCcc: vi.fn(async () => []),
  findClaimsWithAttachmentByCcc: vi.fn(async () => []),
}))
vi.mock('../services/nhisScanAttachService', async () => {
  const actual = await vi.importActual('../services/nhisScanAttachService')
  return { ...actual, ...service }
})

const rotation = vi.hoisted(() => ({
  getPdfPageCount: vi.fn(async () => 2),
  applyTurns: vi.fn(async (file, turns) => {
    const turned = new File(['turned'], file.name, { type: file.type })
    turned.turnsUsed = turns
    return turned
  }),
}))
vi.mock('../utils/nhisScanRotation', async () => {
  const actual = await vi.importActual('../utils/nhisScanRotation')
  return { ...actual, ...rotation }
})

import NhisScanAttach from './NhisScanAttach'

// Invented placeholder data only: no real patient, member number or claim.
const claimA = {
  id: 'a', claim_number: 'NHIS-900001', surname: 'TESTSURNAME', other_names: 'TESTOTHER',
  service_date_from: '2026-11-05', member_no: '00000001', folder_no: 'T-0001', status: 'served', updated_at: 't1',
}
const claimB = { ...claimA, id: 'b', claim_number: 'NHIS-900002', service_date_from: '2026-11-06' }

const makeFile = (name, size = 1000) => {
  const file = new File(['x'], name, { type: 'application/pdf' })
  return Object.defineProperty(file, 'size', { value: size })
}
const choose = (...files) => fireEvent.change(document.querySelector('input[type=file]'), { target: { files } })

describe('NhisScanAttach', () => {
  beforeEach(() => {
    window.localStorage.clear()
    auth.value = { role: 'admin', organization: { id: 'org-1' }, profile: {} }
    Object.values(service).forEach((fn) => fn.mockClear())
    Object.values(rotation).forEach((fn) => fn.mockClear())
    rotation.getPdfPageCount.mockResolvedValue(2)
    service.findClaimsWithoutAttachmentByCcc.mockResolvedValue([claimA])
    URL.createObjectURL = vi.fn(() => 'blob:scan')
    URL.revokeObjectURL = vi.fn()
  })

  it('is closed to roles that cannot correct NHIS claims', () => {
    auth.value = { role: 'pharmacist', organization: { id: 'org-1' }, profile: {} }
    render(<NhisScanAttach />)
    expect(screen.getByText(/Not available for your role/)).toBeInTheDocument()
    expect(document.querySelector('input[type=file]')).toBeNull()
  })

  it('keeps the CCC box to at most five digits and drops letters', async () => {
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf'))
    const box = await screen.findByLabelText(/CCC written on the scan/i)
    fireEvent.change(box, { target: { value: '5799122222' } })
    expect(box).toHaveValue('57991')
    fireEvent.change(box, { target: { value: 'ab12-3 cd45x6' } })
    expect(box).toHaveValue('12345')
  })

  it('finds the claim by CCC, needs the tick, then attaches and moves to the next scan', async () => {
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0002.pdf'), makeFile('NOV_0001.pdf'))
    expect(await screen.findByText('NOV_0001.pdf', { selector: 'strong' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/CCC written on the scan/i), { target: { value: '12345' } })
    fireEvent.click(screen.getByRole('button', { name: /find claim/i }))
    expect(await screen.findByText('NHIS-900001')).toBeInTheDocument()
    expect(service.findClaimsWithoutAttachmentByCcc).toHaveBeenCalledWith('12345')

    const attach = screen.getByRole('button', { name: /attach and go to next/i })
    expect(attach).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(attach).toBeEnabled()
    fireEvent.click(attach)

    await waitFor(() => expect(service.attachScanToClaim).toHaveBeenCalledTimes(1))
    expect(service.attachScanToClaim.mock.calls[0][0]).toMatchObject({ claim: claimA, organizationId: 'org-1' })
    expect(service.attachScanToClaim.mock.calls[0][0].file.name).toBe('NOV_0001.pdf')
    expect(await screen.findByText('NOV_0002.pdf', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByLabelText(/CCC written on the scan/i)).toHaveValue('')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(JSON.parse(window.localStorage.getItem('hf-scan-attach-done'))['org-1']).toEqual(['NOV_0001.pdf'])
  })

  it('does not guess when several claims share a CCC: the person must choose', async () => {
    service.findClaimsWithoutAttachmentByCcc.mockResolvedValue([claimA, claimB])
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf'))
    fireEvent.change(await screen.findByLabelText(/CCC written on the scan/i), { target: { value: '12345' } })
    fireEvent.click(screen.getByRole('button', { name: /find claim/i }))
    expect(await screen.findByText(/2 claims share this CCC/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('button', { name: /attach and go to next/i })).toBeDisabled()
    fireEvent.click(screen.getAllByRole('radio')[1])
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: /attach and go to next/i }))
    await waitFor(() => expect(service.attachScanToClaim.mock.calls[0][0].claim.id).toBe('b'))
  })

  it('says so when no claim has the CCC, and lets the person skip with the reason in the report', async () => {
    service.findClaimsWithoutAttachmentByCcc.mockResolvedValue([])
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf'))
    fireEvent.change(await screen.findByLabelText(/CCC written on the scan/i), { target: { value: '11111' } })
    fireEvent.click(screen.getByRole('button', { name: /find claim/i }))
    expect(await screen.findByText(/No claim without an attachment has this CCC/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /skip this scan/i }))
    expect(await screen.findByText(/This session: 0 attached, 1 skipped/)).toBeInTheDocument()
    expect(screen.getByText(/NOV_0001.pdf — skipped \(No claim found for this CCC\)/)).toBeInTheDocument()
    expect(service.attachScanToClaim).not.toHaveBeenCalled()
  })

  it('says "Already done" when the CCC belongs to a claim that already has a prescription, and records that reason', async () => {
    service.findClaimsWithoutAttachmentByCcc.mockResolvedValue([])
    service.findClaimsWithAttachmentByCcc.mockResolvedValueOnce([
      { id: 'done-1', claim_number: 'NHIS-900777', surname: 'TESTER', other_names: 'ANNA', service_date_from: '2026-11-05' },
    ])
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0002.pdf'))
    fireEvent.change(await screen.findByLabelText(/CCC written on the scan/i), { target: { value: '22222' } })
    fireEvent.click(screen.getByRole('button', { name: /find claim/i }))
    expect(await screen.findByText(/already has a prescription attached/i)).toBeInTheDocument()
    expect(screen.getByText(/NHIS-900777 · TESTER ANNA · Visit/)).toBeInTheDocument()
    expect(screen.queryByText(/No claim without an attachment has this CCC/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /skip this scan/i }))
    expect(await screen.findByText(/NOV_0002.pdf — skipped \(Claim already has a prescription\)/)).toBeInTheDocument()
  })

  it('still shows the plain "no claim" message if the already-done lookup fails', async () => {
    service.findClaimsWithoutAttachmentByCcc.mockResolvedValue([])
    service.findClaimsWithAttachmentByCcc.mockRejectedValueOnce(new Error('network'))
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0003.pdf'))
    fireEvent.change(await screen.findByLabelText(/CCC written on the scan/i), { target: { value: '33333' } })
    fireEvent.click(screen.getByRole('button', { name: /find claim/i }))
    expect(await screen.findByText(/No claim without an attachment has this CCC/)).toBeInTheDocument()
  })

  it('shows a refusal in plain words and keeps the scan in place', async () => {
    service.attachScanToClaim.mockRejectedValueOnce({ message: 'This claim already has an attachment. It was not replaced.' })
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf'))
    fireEvent.change(await screen.findByLabelText(/CCC written on the scan/i), { target: { value: '12345' } })
    fireEvent.click(screen.getByRole('button', { name: /find claim/i }))
    await screen.findByText('NHIS-900001')
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: /attach and go to next/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/already has an attachment/i)
    expect(screen.getByText('NOV_0001.pdf', { selector: 'strong' })).toBeInTheDocument()
    expect(window.localStorage.getItem('hf-scan-attach-done')).toBeNull()
  })

  it('offers only to skip a file that is too big', async () => {
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf', 4 * 1024 * 1024))
    expect(await screen.findByRole('alert')).toHaveTextContent(/larger than 3 MB/)
    expect(screen.queryByLabelText(/CCC written on the scan/i)).toBeNull()
  })


  it('turns pages one at a time and attaches the turned file, not the original', async () => {
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf'))
    fireEvent.click(await screen.findByRole('button', { name: /turn page 2/i }))
    await waitFor(() => expect(rotation.applyTurns).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'NOV_0001.pdf' }), [0, 90]))
    expect(await screen.findByRole('button', { name: /turn page 2 \(90°\)/i })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/CCC written on the scan/i), { target: { value: '12345' } })
    fireEvent.click(screen.getByRole('button', { name: /find claim/i }))
    await screen.findByText('NHIS-900001')
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: /attach and go to next/i }))
    await waitFor(() => expect(service.attachScanToClaim).toHaveBeenCalledTimes(1))
    const sent = service.attachScanToClaim.mock.calls[0][0].file
    expect(sent.name).toBe('NOV_0001.pdf')
    expect(sent.turnsUsed).toEqual([0, 90])
  })

  it('turns every page at once, and a fourth press brings a page back to upright', async () => {
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf'))
    fireEvent.click(await screen.findByRole('button', { name: /turn all pages/i }))
    await waitFor(() => expect(rotation.applyTurns).toHaveBeenLastCalledWith(expect.anything(), [90, 90]))
    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByRole('button', { name: /turn page 1/i }))
    await waitFor(() => expect(rotation.applyTurns).toHaveBeenLastCalledWith(expect.anything(), [0, 90]))
  })

  it('attaches the original and says so when the pages cannot be read', async () => {
    rotation.getPdfPageCount.mockRejectedValue(new Error('encrypted'))
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf'))
    expect(await screen.findByText(/pages cannot be turned here/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /turn page/i })).toBeNull()
    fireEvent.change(screen.getByLabelText(/CCC written on the scan/i), { target: { value: '12345' } })
    fireEvent.click(screen.getByRole('button', { name: /find claim/i }))
    await screen.findByText('NHIS-900001')
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: /attach and go to next/i }))
    await waitFor(() => expect(service.attachScanToClaim).toHaveBeenCalledTimes(1))
    expect(service.attachScanToClaim.mock.calls[0][0].file.turnsUsed).toBeUndefined()
  })

  it('remembers finished scans on this computer so a restart does not repeat them', async () => {
    window.localStorage.setItem('hf-scan-attach-done', JSON.stringify({ 'org-1': ['NOV_0001.pdf'] }))
    render(<NhisScanAttach />)
    choose(makeFile('NOV_0001.pdf'), makeFile('NOV_0002.pdf'))
    expect(await screen.findByText('NOV_0002.pdf', { selector: 'strong' })).toBeInTheDocument()
    expect(screen.getByText(/1 already attached earlier on this computer/)).toBeInTheDocument()
  })
})
