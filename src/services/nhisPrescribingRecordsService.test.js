import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabase', () => ({
  getCachedSupabaseSession: () => null,
  supabase: {
    from: vi.fn(),
  },
}))

vi.mock('./branchServerApi', () => ({
  createBranchRecord: vi.fn(),
  listBranchRecords: vi.fn(),
  shouldUseBranchServer: vi.fn(() => false),
  updateBranchRecord: vi.fn(),
}))

vi.mock('./connectivityService', () => ({
  getConnectivityState: vi.fn(() => ({ internetAvailable: true })),
}))

vi.mock('./auditService', () => ({
  tryLogAuditEvent: vi.fn(),
}))

import { supabase } from '../lib/supabase'
import {
  applyNhisPrescribingFacilitySnapshot,
  buildNhisPrescriptionSourceSnapshot,
  createNhisPrescriber,
  createNhisPrescribingFacility,
  dedupeNhisPrescribers,
  getNhisPrescriberDisplayName,
  getNhisPrescriberTextPatch,
  getNhisPrescribingFacilityDisplayName,
  getNhisClaimFacilityOptions,
  listNhisPrescribers,
  listNhisPrescribingFacilities,
  normalizeNhisPrescriberPayload,
  normalizeNhisPrescribingFacilityPayload,
} from './nhisPrescribingRecordsService'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('NHIS prescribing records service', () => {
  it('collapses case and spacing duplicates while preserving selected IDs and conflicting codes', () => {
    const rows = [
      { id: 'a', facility_name: '37 Military Hospital' },
      { id: 'b', facility_name: '37 MILITARY   HOSPITAL', nhia_facility_code: 'X' },
      { id: 'c', facility_name: 'Other Hospital', nhia_facility_code: 'Y' },
      { id: 'd', facility_name: 'OTHER HOSPITAL', nhia_facility_code: 'Z' },
      { id: 'e', facility_name: '37 Military Hospital', status: 'inactive' },
    ]
    expect(getNhisClaimFacilityOptions(rows).map(row => row.id)).toEqual(['b', 'c', 'd'])
    expect(getNhisClaimFacilityOptions(rows, 'a').map(row => row.id)).toEqual(['a', 'c', 'd'])
    expect(rows).toHaveLength(5)
  })
  it('expands confirmed aliases and preserves the selected record when collapsing choices', () => {
    const records = ['KBT', 'kbth', 'KTH', 'Korle Bu Teaching Hospital', 'Other Hospital']
      .map((facility_name, id) => ({ id: String(id), facility_name }))
    for (const facility of records.slice(0, 4)) {
      expect(getNhisPrescribingFacilityDisplayName(facility)).toBe('Korle Bu Teaching Hospital')
    }
    expect(getNhisClaimFacilityOptions(records).map(row => row.id)).toEqual(['3', '4'])
    expect(getNhisClaimFacilityOptions(records, '1').map(row => row.id)).toEqual(['1', '4'])
    expect(records[1].facility_name).toBe('kbth')
    expect(getNhisPrescribingFacilityDisplayName({ facility_name: 'ABC' })).toBe('ABC')
  })
  it('keeps spaces after Dr while clearing stale saved-doctor identity', () => {
    for (const value of ['D', 'Dr', 'Dr ', 'Dr J', 'Dr John ', 'Dr. John ']) {
      expect(getNhisPrescriberTextPatch(value)).toMatchObject({
        physicianName: value, prescriberNameSnapshot:value,
        prescriberId:'', prescriber_id:null, prescriber_license_snapshot:null,
      })
    }
    expect(getNhisPrescriberTextPatch('Dr John ').prescriber_name_snapshot).toBe('Dr John')
  })

  it('loads doctors after the first thousand in stable pages', async () => {
    const page = (start) => Array.from({length:500},(_,i)=>({id:`p-${start+i}`,full_name:`Doctor ${start+i}`}))
    const last = {id:'new-doctor',full_name:'Zara New Doctor'}
    const query = {select:vi.fn(),order:vi.fn(),range:vi.fn()
      .mockResolvedValueOnce({data:page(0),error:null})
      .mockResolvedValueOnce({data:page(500),error:null})
      .mockResolvedValueOnce({data:[last],error:null})}
    query.select.mockReturnValue(query); query.order.mockReturnValue(query)
    supabase.from.mockReturnValue(query)
    const rows = await listNhisPrescribers({all:true,status:'all'})
    expect(rows).toHaveLength(1001)
    expect(rows.at(-1)).toEqual(last)
    expect(query.range).toHaveBeenNthCalledWith(3,1000,1499)
  })

  it('does not hide a failed later register page behind incomplete results', async () => {
    const query = {select:vi.fn(),order:vi.fn(),range:vi.fn()
      .mockResolvedValueOnce({data:Array.from({length:500},(_,i)=>({id:`p${i}`})),error:null})
      .mockResolvedValueOnce({data:null,error:new Error('Register unavailable')})}
    query.select.mockReturnValue(query); query.order.mockReturnValue(query)
    supabase.from.mockReturnValue(query)
    await expect(listNhisPrescribers({all:true})).rejects.toThrow('Register unavailable')
  })
  it('normalizes facility and prescriber payloads with organization scope', () => {
    expect(normalizeNhisPrescribingFacilityPayload({
      facilityName: '  Korle Bu OPD ',
      nhiaFacilityCode: ' KBTH ',
      facilityType: 'Hospital',
    }, {
      organizationId: '542fe9df-3211-4046-bd90-b101d249b7f9',
      branchId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
    })).toMatchObject({
      organization_id: '542fe9df-3211-4046-bd90-b101d249b7f9',
      branch_id: '11111111-1111-4111-8111-111111111111',
      facility_name: 'Korle Bu OPD',
      nhia_facility_code: 'KBTH',
      facility_type: 'Hospital',
      updated_by: '22222222-2222-4222-8222-222222222222',
    })

    expect(normalizeNhisPrescriberPayload({
      fullName: '  Dr Ama Test ',
      licenseNumber: ' MDC-123 ',
      professionalType: 'Doctor',
    }, {
      organizationId: '542fe9df-3211-4046-bd90-b101d249b7f9',
    })).toMatchObject({
      organization_id: '542fe9df-3211-4046-bd90-b101d249b7f9',
      full_name: 'Dr Ama Test',
      license_number: 'MDC-123',
      professional_type: 'Doctor',
    })
  })

  it('builds claim snapshots without replacing existing export field names', () => {
    const snapshot = buildNhisPrescriptionSourceSnapshot({
      facility: {
        id: '11111111-1111-4111-8111-111111111111',
        facility_name: 'Korle Bu OPD',
        nhia_facility_code: 'KBTH',
      },
      prescriber: {
        id: '22222222-2222-4222-8222-222222222222',
        full_name: 'Dr Ama Test',
        license_number: 'MDC-123',
      },
    })

    expect(snapshot).toMatchObject({
      prescribingFacilityId: '11111111-1111-4111-8111-111111111111',
      prescribing_facility_id: '11111111-1111-4111-8111-111111111111',
      prescriberId: '22222222-2222-4222-8222-222222222222',
      prescriber_id: '22222222-2222-4222-8222-222222222222',
      referringFacility: 'Korle Bu OPD',
      physicianName: 'Dr Ama Test (MDC-123)',
      prescribing_facility_name_snapshot: 'Korle Bu OPD',
      prescribing_facility_code_snapshot: 'KBTH',
      prescriber_name_snapshot: 'Dr Ama Test',
      prescriber_license_snapshot: 'MDC-123',
    })
  })

  it('keeps prescriber and facility suggestions safe when a saved row is missing', () => {
    expect(getNhisPrescribingFacilityDisplayName(null)).toBe('')
    expect(getNhisPrescribingFacilityDisplayName({ facilityName: 'KBTH' })).toBe('Korle Bu Teaching Hospital')
    expect(getNhisPrescriberDisplayName(null)).toBe('')
    expect(getNhisPrescriberDisplayName({ fullName: 'Dr Duke Gyemah' })).toBe('Dr Duke Gyemah')
    expect(getNhisPrescriberDisplayName({
      full_name: 'Dr Duke Gyemah',
      license_number: 'MDC-100',
    })).toBe('Dr Duke Gyemah (MDC-100)')

    expect(buildNhisPrescriptionSourceSnapshot({
      facility: null,
      prescriber: null,
    })).toMatchObject({
      referringFacility: '',
      physicianName: '',
      prescribingFacilityId: '',
      prescriberId: '',
    })
  })

  it('collapses deterministic title and punctuation variants without merging different spellings', () => {
    const rows = dedupeNhisPrescribers([
      { id: 'one', full_name: 'DR. SELMA OMORO AMADU', primary_facility_id: 'kbth' },
      { id: 'two', full_name: 'Selma Omoro Amadu', primary_facility_id: 'kbth' },
      { id: 'three', full_name: 'Selam Omoro Amadu', primary_facility_id: 'kbth' },
    ])
    expect(rows.map((row) => row.id)).toEqual(['one', 'three'])
  })

  it('preserves a manually entered prescriber when the facility is selected afterward', () => {
    const updated = applyNhisPrescribingFacilitySnapshot({
      physicianName: 'Dr Akosua Mensah',
      prescriberId: '',
      prescriber_id: null,
      prescriberNameSnapshot: 'Dr Akosua Mensah',
      prescriber_name_snapshot: 'Dr Akosua Mensah',
      prescriberLicenseSnapshot: '',
      prescriber_license_snapshot: null,
    }, {
      id: '11111111-1111-4111-8111-111111111111',
      facility_name: 'Koforidua Polyclinic',
      nhia_facility_code: 'KPH',
    })

    expect(updated).toMatchObject({
      physicianName: 'Dr Akosua Mensah',
      prescriberNameSnapshot: 'Dr Akosua Mensah',
      prescriber_name_snapshot: 'Dr Akosua Mensah',
      referringFacility: 'Koforidua Polyclinic',
      prescribingFacilityId: '11111111-1111-4111-8111-111111111111',
      prescribing_facility_code_snapshot: 'KPH',
    })
  })

  it('preserves a selected saved prescriber when the facility changes', () => {
    const updated = applyNhisPrescribingFacilitySnapshot({
      physicianName: 'Dr Akosua Mensah (MDC-456)',
      prescriberId: '22222222-2222-4222-8222-222222222222',
      prescriber_id: '22222222-2222-4222-8222-222222222222',
      prescriberNameSnapshot: 'Dr Akosua Mensah',
      prescriber_name_snapshot: 'Dr Akosua Mensah',
      prescriberLicenseSnapshot: 'MDC-456',
      prescriber_license_snapshot: 'MDC-456',
    }, {
      id: '11111111-1111-4111-8111-111111111111',
      facility_name: 'Koforidua Polyclinic',
    })

    expect(updated).toMatchObject({
      physicianName: 'Dr Akosua Mensah (MDC-456)',
      prescriberId: '22222222-2222-4222-8222-222222222222',
      prescriber_id: '22222222-2222-4222-8222-222222222222',
      prescriberLicenseSnapshot: 'MDC-456',
      referringFacility: 'Koforidua Polyclinic',
    })
  })

  it('creates facilities and prescribers through additive master tables', async () => {
    const facilityInsert = vi.fn(() => ({
      select: vi.fn(() => ({
        single: vi.fn().mockResolvedValue({
          data: { id: 'facility-1', facility_name: 'Korle Bu OPD' },
          error: null,
        }),
      })),
    }))
    const prescriberInsert = vi.fn(() => ({
      select: vi.fn(() => ({
        single: vi.fn().mockResolvedValue({
          data: { id: 'prescriber-1', full_name: 'Dr Ama Test' },
          error: null,
        }),
      })),
    }))

    supabase.from.mockImplementation((table) => {
      if (table === 'nhis_prescribing_facilities') return { insert: facilityInsert }
      if (table === 'nhis_prescribers') return { insert: prescriberInsert }
      return { insert: vi.fn() }
    })

    await expect(createNhisPrescribingFacility({
      facilityName: 'Korle Bu OPD',
    }, {
      organizationId: '542fe9df-3211-4046-bd90-b101d249b7f9',
    })).resolves.toMatchObject({ facility_name: 'Korle Bu OPD' })

    await expect(createNhisPrescriber({
      fullName: 'Dr Ama Test',
    }, {
      organizationId: '542fe9df-3211-4046-bd90-b101d249b7f9',
    })).resolves.toMatchObject({ full_name: 'Dr Ama Test' })

    expect(facilityInsert.mock.calls[0][0][0]).toMatchObject({
      organization_id: '542fe9df-3211-4046-bd90-b101d249b7f9',
      facility_name: 'Korle Bu OPD',
    })
    expect(prescriberInsert.mock.calls[0][0][0]).toMatchObject({
      organization_id: '542fe9df-3211-4046-bd90-b101d249b7f9',
      full_name: 'Dr Ama Test',
    })
  })

  it('reloads saved organization records through RLS-protected master tables', async () => {
    const facilityRows = [{ id: 'facility-1', organization_id: 'org-1', facility_name: 'Korle Bu OPD' }]
    const prescriberRows = [{ id: 'prescriber-1', organization_id: 'org-1', full_name: 'Dr Ama Test' }]
    const listQuery = (rows) => {
      const query = {
        select: vi.fn(() => query),
        order: vi.fn(() => query),
        limit: vi.fn(() => Promise.resolve({ data: rows, error: null })),
      }
      return query
    }

    supabase.from.mockImplementation((table) => {
      if (table === 'nhis_prescribing_facilities') return listQuery(facilityRows)
      if (table === 'nhis_prescribers') return listQuery(prescriberRows)
      throw new Error(`Unexpected table: ${table}`)
    })

    await expect(listNhisPrescribingFacilities({ status: 'all' })).resolves.toEqual(facilityRows)
    await expect(listNhisPrescribers({ status: 'all' })).resolves.toEqual(prescriberRows)
  })
})
