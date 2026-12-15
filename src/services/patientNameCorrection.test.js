import { beforeEach, describe, expect, it, vi } from 'vitest'

const { fromMock, routeWrite, tryLogAuditEvent, updateBranchRecord } = vi.hoisted(() => ({
  fromMock: vi.fn(),
  routeWrite: vi.fn(),
  tryLogAuditEvent: vi.fn(),
  updateBranchRecord: vi.fn(),
}))

vi.mock('../lib/supabase', () => ({ supabase: { from: fromMock } }))
vi.mock('./auditService', () => ({ tryLogAuditEvent }))
vi.mock('./branchServerApi', () => ({
  createBranchRecord: vi.fn(),
  listBranchRecords: vi.fn(),
  updateBranchRecord,
}))
vi.mock('./apiRouter', () => ({
  routeRead: vi.fn(),
  routeWrite,
  shouldRouteToLocal: vi.fn(),
}))
vi.mock('./connectivityService', () => ({ getConnectivityState: vi.fn() }))
vi.mock('./tierAccessService', () => ({ invokeTierAccess: vi.fn() }))

import { formatNhiaMemberName, planNhiaNameCorrection } from '../utils/patientNameCorrection'
import { correctPatientNameFromNhia } from './patientService'

describe('planNhiaNameCorrection', () => {
  it('updates when NHIA corrected part of the name', () => {
    expect(planNhiaNameCorrection('Ama Boateng', 'ABENA BOATENG')).toEqual({ action: 'update', newName: 'Abena Boateng' })
  })

  it('does nothing when the names are the same words in any case or order', () => {
    expect(planNhiaNameCorrection('Abena Boateng', 'ABENA BOATENG').action).toBe('none')
    expect(planNhiaNameCorrection('Abena Boateng', 'BOATENG  ABENA').action).toBe('none')
  })

  it('asks for a manual check when the names share no word', () => {
    expect(planNhiaNameCorrection('Kofi Mensah', 'ABENA BOATENG')).toEqual({ action: 'review', newName: 'Abena Boateng' })
  })

  it('does nothing when either name is missing', () => {
    expect(planNhiaNameCorrection('', 'ABENA BOATENG').action).toBe('none')
    expect(planNhiaNameCorrection('Abena Boateng', '   ').action).toBe('none')
  })

  it('keeps mixed-case names from NHIA as sent', () => {
    expect(formatNhiaMemberName('Abena  Boateng')).toBe('Abena Boateng')
    expect(formatNhiaMemberName('MARY-ANN O\'NEIL')).toBe('Mary-Ann O\'Neil')
  })
})

describe('correctPatientNameFromNhia', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    routeWrite.mockImplementation(({ cloud }) => cloud())
  })

  const buildQuery = (data) => {
    const query = {
      update: vi.fn(() => query),
      eq: vi.fn(() => query),
      select: vi.fn(async () => ({ data, error: null })),
    }
    fromMock.mockReturnValue(query)
    return query
  }

  it('saves only the name on the patient record and logs it', async () => {
    const query = buildQuery([{ id: 'p1' }])
    const result = await correctPatientNameFromNhia({ patientId: 'p1', currentName: 'Ama Boateng', nhiaName: 'ABENA BOATENG' })

    expect(result).toEqual({ status: 'updated', oldName: 'Ama Boateng', newName: 'Abena Boateng' })
    expect(fromMock).toHaveBeenCalledWith('patients')
    const changes = query.update.mock.calls[0][0]
    expect(Object.keys(changes).sort()).toEqual(['full_name', 'updated_at'])
    expect(changes.full_name).toBe('Abena Boateng')
    expect(query.eq).toHaveBeenCalledWith('id', 'p1')
    expect(tryLogAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      eventType: 'patient.name_corrected_from_nhia',
      entityId: 'p1',
    }))
  })

  it('writes to the branch server when routed locally', async () => {
    routeWrite.mockImplementation(({ local }) => local())
    updateBranchRecord.mockResolvedValue({})
    await correctPatientNameFromNhia({ patientId: 'p1', currentName: 'Ama Boateng', nhiaName: 'ABENA BOATENG' })
    expect(updateBranchRecord).toHaveBeenCalledWith('patients', 'p1', { full_name: 'Abena Boateng' })
  })

  it('does not write when the name is already right', async () => {
    const result = await correctPatientNameFromNhia({ patientId: 'p1', currentName: 'Abena Boateng', nhiaName: 'ABENA BOATENG' })
    expect(result.status).toBe('unchanged')
    expect(routeWrite).not.toHaveBeenCalled()
  })

  it('never overwrites a patient whose name shares nothing with NHIA', async () => {
    const result = await correctPatientNameFromNhia({ patientId: 'p1', currentName: 'Kofi Mensah', nhiaName: 'ABENA BOATENG' })
    expect(result).toEqual({ status: 'needs-review', nhiaName: 'Abena Boateng' })
    expect(routeWrite).not.toHaveBeenCalled()
  })

  it.each(['', 'nhis-claim-123', 'pending-abc'])('skips when there is no saved patient record (%s)', async (patientId) => {
    const result = await correctPatientNameFromNhia({ patientId, currentName: 'Ama Boateng', nhiaName: 'ABENA BOATENG' })
    expect(result.status).toBe('skipped')
    expect(routeWrite).not.toHaveBeenCalled()
  })

  it('reports an error when the database changed no row', async () => {
    buildQuery([])
    await expect(
      correctPatientNameFromNhia({ patientId: 'p1', currentName: 'Ama Boateng', nhiaName: 'ABENA BOATENG' })
    ).rejects.toThrow('could not be updated')
    expect(tryLogAuditEvent).not.toHaveBeenCalled()
  })
})
