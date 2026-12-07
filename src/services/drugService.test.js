import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invokeTierAccess, fromMock, getBranchInventory, deleteBranchInventoryDrug, routeReadMock, routeWriteMock, createBranchDrug, updateBranchDrug } = vi.hoisted(() => ({
  createBranchDrug: vi.fn(),
  updateBranchDrug: vi.fn(),
  invokeTierAccess: vi.fn(),
  fromMock: vi.fn(),
  getBranchInventory: vi.fn(),
  deleteBranchInventoryDrug: vi.fn(),
  routeReadMock: vi.fn(),
  routeWriteMock: vi.fn(),
}))

vi.mock('./tierAccessService', () => ({
  invokeTierAccess,
}))

vi.mock('../lib/supabase', () => ({
  getCachedSupabaseSession: vi.fn().mockReturnValue({}),
  supabase: {
    from: fromMock,
  },
}))

vi.mock('./branchServerApi', () => ({
  getBranchInventory,
  deleteBranchInventoryDrug,
  createBranchDrug,
  updateBranchDrug,
}))

vi.mock('./apiRouter', () => ({
  routeRead: routeReadMock,
  routeWrite: routeWriteMock,
}))

import {
  calculateDrugStatus,
  addDrug,
  getAllDrugs,
  getExpiringDrugs,
  getLowStockDrugs,
  isDefaultCatalogDrug,
  resetInventoryAlertCacheForTests,
  searchDrugs,
  updateDrug,
  deleteDrug,
} from './drugService'

describe('drugService catalog handling', () => {
  beforeEach(() => {
    invokeTierAccess.mockReset()
    fromMock.mockReset()
    getBranchInventory.mockReset()
    deleteBranchInventoryDrug.mockReset()
    routeReadMock.mockReset()
    routeWriteMock.mockReset()
    routeReadMock.mockImplementation(({ cloud }) => cloud())
    routeWriteMock.mockImplementation(({ cloud }) => cloud())
    resetInventoryAlertCacheForTests()
  })

  it('saves a new medicine and an edit on the pharmacy server when offline', async () => {
    routeWriteMock.mockImplementation(({ local }) => local())
    createBranchDrug.mockResolvedValue({ id: 'local-1', name: 'Amox', is_nhis_listed: 0, sale_on_return: 1 })
    updateBranchDrug.mockResolvedValue({ id: 'local-1', name: 'Amox', quantity: 30, is_nhis_listed: 1 })

    const created = await addDrug({ name: 'Amox', batchNumber: 'B1', expiryDate: '2030-01-01', quantity: 10, price: 5 })
    const updated = await updateDrug('local-1', { name: 'Amox', batchNumber: 'B1', expiryDate: '2030-01-01', quantity: 30, price: 5 })

    expect(invokeTierAccess).not.toHaveBeenCalled()
    expect(createBranchDrug).toHaveBeenCalledWith(expect.objectContaining({ name: 'Amox', quantity: 10 }))
    expect(created).toMatchObject({ id: 'local-1', is_nhis_listed: false, sale_on_return: true, _saveAction: 'create_offline' })
    expect(updateBranchDrug).toHaveBeenCalledWith('local-1', expect.objectContaining({ quantity: 30 }))
    expect(updated.is_nhis_listed).toBe(true)
  })

  it('deduplicates concurrent inventory alert reads', async () => {
    const lowStockQuery = { select: vi.fn().mockResolvedValue({ data: [{ id: 'low', quantity: 1 }], error: null }) }
    const expiringQuery = { select: vi.fn().mockResolvedValue({ data: [{ id: 'soon', quantity: 1, expiry_date: '2026-09-20' }], error: null }) }
    fromMock.mockImplementationOnce(() => lowStockQuery).mockImplementationOnce(() => expiringQuery)

    await expect(Promise.all([getLowStockDrugs(), getLowStockDrugs()])).resolves.toEqual([
      [{ id: 'low', quantity: 1 }],
      [{ id: 'low', quantity: 1 }],
    ])
    await expect(Promise.all([getExpiringDrugs(), getExpiringDrugs()])).resolves.toEqual([
      [{ id: 'soon', quantity: 1, expiry_date: '2026-09-20' }],
      [{ id: 'soon', quantity: 1, expiry_date: '2026-09-20' }],
    ])
    expect(fromMock).toHaveBeenCalledTimes(2)
  })

  describe('stock alerts limited to one branch (BRANCH-001)', () => {
    const inDays = (days) => {
      const date = new Date()
      date.setDate(date.getDate() + days)
      return date.toISOString().slice(0, 10)
    }

    it('reads the low-stock alert for a branch through the branch-aware inventory call, not the organisation-wide view', async () => {
      invokeTierAccess.mockResolvedValue({
        drugs: [
          { id: 'low', name: 'Low item', quantity: 2, reorder_level: 10, status: 'active' },
          { id: 'fine', name: 'Fine item', quantity: 50, reorder_level: 10, status: 'active' },
        ],
      })

      const rows = await getLowStockDrugs({ branchId: 'branch-b' })

      expect(rows.map((row) => row.id)).toEqual(['low'])
      expect(invokeTierAccess).toHaveBeenCalledWith(expect.objectContaining({ action: 'get_drugs', branchId: 'branch-b' }))
      expect(fromMock).not.toHaveBeenCalled()
    })

    it('reads the expiring alert for a branch the same way and keeps only what expires within 30 days', async () => {
      invokeTierAccess.mockResolvedValue({
        drugs: [
          { id: 'soon', name: 'Soon', quantity: 5, expiry_date: inDays(10), status: 'active' },
          { id: 'later', name: 'Later', quantity: 5, expiry_date: inDays(90), status: 'active' },
          { id: 'gone', name: 'Already expired', quantity: 5, expiry_date: inDays(-3), status: 'active' },
          { id: 'none', name: 'No expiry', quantity: 5, expiry_date: null, status: 'active' },
        ],
      })

      const rows = await getExpiringDrugs({ branchId: 'branch-b' })

      expect(rows.map((row) => row.id)).toEqual(['soon'])
      expect(invokeTierAccess).toHaveBeenCalledWith(expect.objectContaining({ action: 'get_drugs', branchId: 'branch-b' }))
      expect(fromMock).not.toHaveBeenCalled()
    })

    it('keeps each branch and the whole organisation apart in the short-lived alert cache', async () => {
      invokeTierAccess.mockResolvedValueOnce({ drugs: [{ id: 'b-low', quantity: 1, reorder_level: 10, status: 'active' }] })
      invokeTierAccess.mockResolvedValueOnce({ drugs: [{ id: 'c-low', quantity: 1, reorder_level: 10, status: 'active' }] })
      fromMock.mockImplementationOnce(() => ({ select: vi.fn().mockResolvedValue({ data: [{ id: 'org-low', quantity: 1 }], error: null }) }))

      const branchB = await getLowStockDrugs({ branchId: 'branch-b' })
      const branchC = await getLowStockDrugs({ branchId: 'branch-c' })
      const wholeOrganisation = await getLowStockDrugs()

      expect(branchB.map((row) => row.id)).toEqual(['b-low'])
      expect(branchC.map((row) => row.id)).toEqual(['c-low'])
      expect(wholeOrganisation.map((row) => row.id)).toEqual(['org-low'])
    })
  })

  const createDirectDrugQuery = (rows) => {
    const queryBuilder = {
      select: vi.fn(),
      order: vi.fn(),
      range: vi.fn(),
    }

    queryBuilder.select.mockReturnValue(queryBuilder)
    queryBuilder.order.mockReturnValue(queryBuilder)
    queryBuilder.range.mockResolvedValue({
      data: rows,
      error: null,
    })

    fromMock.mockReturnValue(queryBuilder)
    return queryBuilder
  }

  it('shares concurrent full inventory loads but reads again on a later refresh', async () => {
    const query = createDirectDrugQuery([{ id: 'stock-1', quantity: 3 }])
    await Promise.all([getAllDrugs(), getAllDrugs()])
    expect(query.range).toHaveBeenCalledTimes(1)
    await getAllDrugs()
    expect(query.range).toHaveBeenCalledTimes(2)
  })

  it('identifies shared catalog medicines by reserved batch prefix', () => {
    expect(isDefaultCatalogDrug({ batch_number: 'PDF-IMP-00001' })).toBe(true)
    expect(isDefaultCatalogDrug({ batch_number: 'BT-001' })).toBe(false)
  })

  it('marks zero-quantity shared catalog medicines as catalog items', () => {
    expect(
      calculateDrugStatus({
        batch_number: 'PDF-IMP-00001',
        quantity: 0,
        expiry_date: '2028-12-31',
      })
    ).toBe('catalog')
  })

  it('filters out zero-quantity catalog medicines outside inventory views', async () => {
    createDirectDrugQuery([
      { id: 'catalog-hidden', name: 'Catalog Hidden', batch_number: 'PDF-IMP-00001', quantity: 0 },
      { id: 'catalog-stocked', name: 'Catalog Stocked', batch_number: 'PDF-IMP-00002', quantity: 6 },
      { id: 'custom-drug', name: 'Custom Drug', batch_number: 'BT-001', quantity: 0 },
    ])

    await expect(getAllDrugs()).resolves.toEqual([
      { id: 'catalog-stocked', name: 'Catalog Stocked', batch_number: 'PDF-IMP-00002', quantity: 6 },
      { id: 'custom-drug', name: 'Custom Drug', batch_number: 'BT-001', quantity: 0 },
    ])
  })

  it('loads drugs directly without invoking tier-access for read-only listings', async () => {
    const queryBuilder = createDirectDrugQuery([
      {
        id: 'inactive-drug',
        name: 'Inactive Drug',
        batch_number: 'BT-000',
        quantity: 3,
        status: 'inactive',
      },
      {
        id: 'catalog-hidden',
        name: 'Catalog Hidden',
        batch_number: 'PDF-IMP-00001',
        quantity: 0,
        status: 'active',
      },
      {
        id: 'custom-drug',
        name: 'Custom Drug',
        batch_number: 'BT-001',
        quantity: 5,
        status: 'active',
      },
    ])

    await expect(getAllDrugs()).resolves.toEqual([
      {
        id: 'custom-drug',
        name: 'Custom Drug',
        batch_number: 'BT-001',
        quantity: 5,
        status: 'active',
      },
    ])

    expect(fromMock).toHaveBeenCalledWith('drugs')
    expect(queryBuilder.select).not.toHaveBeenCalledWith('*')
    expect(queryBuilder.select.mock.calls[0][0]).toContain('name')
    expect(queryBuilder.select.mock.calls[0][0]).toContain('quantity')
    expect(queryBuilder.order).toHaveBeenCalledWith('name')
    expect(queryBuilder.order).toHaveBeenCalledWith('id')
    expect(queryBuilder.range).toHaveBeenCalledWith(0, 999)
    expect(invokeTierAccess).not.toHaveBeenCalled()
  })

  it('uses tier-access for catalog-aware inventory loads', async () => {
    invokeTierAccess.mockResolvedValue({
      drugs: [
        {
          id: 'catalog-stocked',
          name: 'Catalog Stocked',
          batch_number: 'PDF-IMP-00001',
          quantity: 0,
          status: 'active',
        },
      ],
    })

    await expect(getAllDrugs({ includeCatalog: true })).resolves.toEqual([
      {
        id: 'catalog-stocked',
        name: 'Catalog Stocked',
        batch_number: 'PDF-IMP-00001',
        quantity: 0,
        status: 'active',
      },
    ])

    expect(invokeTierAccess).toHaveBeenCalledWith({
      action: 'get_drugs',
      includeCatalog: true,
    })
    expect(fromMock).not.toHaveBeenCalled()
  })

  it('can use a direct read for heavy catalog preloads without invoking tier-access', async () => {
    const queryBuilder = createDirectDrugQuery([
      {
        id: 'catalog-stocked',
        name: 'Catalog Stocked',
        batch_number: 'PDF-IMP-00001',
        quantity: 0,
        status: 'active',
      },
      {
        id: 'inactive-stock',
        name: 'Inactive Stock',
        batch_number: 'BT-002',
        quantity: 10,
        status: 'inactive',
      },
    ])

    await expect(
      getAllDrugs({ includeCatalog: true, preferDirectRead: true })
    ).resolves.toEqual([
      {
        id: 'catalog-stocked',
        name: 'Catalog Stocked',
        batch_number: 'PDF-IMP-00001',
        quantity: 0,
        status: 'active',
      },
    ])

    expect(fromMock).toHaveBeenCalledWith('drugs')
    expect(queryBuilder.select).not.toHaveBeenCalledWith('*')
    expect(queryBuilder.select.mock.calls[0][0]).toContain('nhis_price')
    expect(invokeTierAccess).not.toHaveBeenCalled()
  })

  it('rejects script-like drug names before saving', async () => {
    await expect(addDrug({
      name: '<script>alert(1)</script>',
      expiryDate: '2026-12-31',
      quantity: 10,
      price: 5,
    })).rejects.toThrow('Drug name cannot contain HTML or script characters.')

    expect(invokeTierAccess).not.toHaveBeenCalled()
  })

  it('does not pass hosted branch ids into local branch inventory reads', async () => {
    const localRows = [
      {
        id: 'local-branch-stock',
        name: 'Anastrazole 1mg',
        branch_id: 'local-branch-id',
        quantity: 20,
      },
      {
        id: 'unassigned-local-stock',
        name: 'Paracetamol Verify',
        branch_id: null,
        quantity: 5,
      },
    ]
    routeReadMock.mockImplementationOnce(({ local }) => local())
    getBranchInventory.mockResolvedValueOnce(localRows)

    await expect(
      getAllDrugs({ includeCatalog: true, branchId: 'hosted-browser-branch-id' })
    ).resolves.toEqual(localRows)

    expect(getBranchInventory).toHaveBeenCalledWith({ limit: 20000 })
    expect(invokeTierAccess).not.toHaveBeenCalled()
    expect(fromMock).not.toHaveBeenCalled()
  })

  it('uses tier-access for POS-friendly reads when requested', async () => {
    invokeTierAccess.mockResolvedValue({
      drugs: [
        {
          id: 'tier-drug',
          name: 'Tier Drug',
          batch_number: 'BT-777',
          quantity: 9,
          status: 'active',
        },
      ],
    })

    await expect(getAllDrugs({ useTierAccess: true })).resolves.toEqual([
      {
        id: 'tier-drug',
        name: 'Tier Drug',
        batch_number: 'BT-777',
        quantity: 9,
        status: 'active',
      },
    ])

    expect(invokeTierAccess).toHaveBeenCalledWith({
      action: 'get_drugs',
      includeCatalog: false,
    })
    expect(fromMock).not.toHaveBeenCalled()
  })

  it('uses tier-access for bounded POS search results', async () => {
    invokeTierAccess.mockResolvedValue({
      drugs: [
        {
          id: 'match-1',
          name: 'Amoxicillin',
          batch_number: 'AMX-001',
          quantity: 12,
          status: 'active',
        },
      ],
    })

    await expect(
      searchDrugs('amox', {
        useTierAccess: true,
        inStockOnly: true,
        limit: 30,
      })
    ).resolves.toEqual([
      {
        id: 'match-1',
        name: 'Amoxicillin',
        batch_number: 'AMX-001',
        quantity: 12,
        status: 'active',
      },
    ])

    expect(invokeTierAccess).toHaveBeenCalledWith({
      action: 'get_drugs',
      includeCatalog: false,
      searchTerm: 'amox',
      limit: 30,
      inStockOnly: true,
    })
    expect(fromMock).not.toHaveBeenCalled()
  })

  it('filters tier-access search results on the client for old deployed functions', async () => {
    invokeTierAccess.mockResolvedValue({
      drugs: [
        {
          id: 'match-1',
          name: 'Lydia Emergency Contraceptive',
          batch_number: 'LYD-001',
          quantity: 5,
          status: 'active',
        },
        {
          id: 'other-1',
          name: 'Paracetamol',
          batch_number: 'PAR-001',
          quantity: 20,
          status: 'active',
        },
      ],
    })

    await expect(
      searchDrugs('Lydia pill', {
        useTierAccess: true,
        inStockOnly: true,
        limit: 30,
      })
    ).resolves.toEqual([
      {
        id: 'match-1',
        name: 'Lydia Emergency Contraceptive',
        batch_number: 'LYD-001',
        quantity: 5,
        status: 'active',
      },
    ])
  })

  it('retries multi-word tier-access search with the first token when exact search returns nothing', async () => {
    invokeTierAccess
      .mockResolvedValueOnce({ drugs: [] })
      .mockResolvedValueOnce({
        drugs: [
          {
            id: 'match-1',
            name: 'Lydia Emergency Contraceptive',
            batch_number: 'LYD-001',
            quantity: 5,
            status: 'active',
          },
        ],
      })

    await expect(
      searchDrugs('Lydia pill', {
        useTierAccess: true,
        inStockOnly: true,
        limit: 30,
      })
    ).resolves.toEqual([
      {
        id: 'match-1',
        name: 'Lydia Emergency Contraceptive',
        batch_number: 'LYD-001',
        quantity: 5,
        status: 'active',
      },
    ])

    expect(invokeTierAccess).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        searchTerm: 'lydia',
      })
    )
  })

  it('returns the updated existing active drug when add resolves a duplicate', async () => {
    invokeTierAccess.mockResolvedValue({
      action: 'update_existing',
      drug: {
        id: 'existing-drug',
        name: 'Paracetamol 500mg',
        batch_number: 'BT-001',
        quantity: 12,
        status: 'active',
      },
    })

    await expect(
      addDrug({
        name: 'Paracetamol 500mg',
        batchNumber: 'BT-001',
        expiryDate: '2028-12-31',
        quantity: 12,
        price: 5,
      })
    ).resolves.toEqual({
      id: 'existing-drug',
      name: 'Paracetamol 500mg',
      batch_number: 'BT-001',
      quantity: 12,
      status: 'active',
      _saveAction: 'update_existing',
    })
  })

  it('surfaces tier-access failures for catalog-aware inventory loads', async () => {
    const tierAccessError = new Error(
      'duplicate key value violates unique constraint "drugs_name_batch_number_key"'
    )
    invokeTierAccess.mockRejectedValue(tierAccessError)

    await expect(getAllDrugs({ includeCatalog: true })).rejects.toThrow(tierAccessError.message)

    expect(invokeTierAccess).toHaveBeenCalledWith({
      action: 'get_drugs',
      includeCatalog: true,
    })
    expect(fromMock).not.toHaveBeenCalled()
  })

  it('routes updates and deletes through tier-access actions', async () => {
    invokeTierAccess
      .mockResolvedValueOnce({ drug: { id: 'drug-1', quantity: 5 } })
      .mockResolvedValueOnce({ drug: { id: 'drug-1', status: 'inactive' } })

    await updateDrug('drug-1', {
      name: 'Paracetamol 500mg',
      batchNumber: 'BT-001',
      expiryDate: '2028-12-31',
      quantity: 5,
      price: 12,
      supplier: 'Supplier',
    })

    await deleteDrug('drug-1')

    expect(invokeTierAccess).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        action: 'update_drug',
        drugId: 'drug-1',
      })
    )

    expect(invokeTierAccess).toHaveBeenNthCalledWith(2, {
      action: 'delete_drug',
      drugId: 'drug-1',
    })
  })
})

describe('drugService target stock level (Reorder Centre phase 1)', () => {
  beforeEach(() => {
    invokeTierAccess.mockReset()
  })

  it('sends a null target stock level when left blank on create', async () => {
    invokeTierAccess.mockResolvedValue({ drug: { id: 'drug-1' } })

    await addDrug({
      name: 'Amoxicillin 500mg',
      expiryDate: '2028-12-31',
      quantity: 8,
      price: 5,
      reorderLevel: 20,
    })

    expect(invokeTierAccess).toHaveBeenCalledWith(
      expect.objectContaining({ drug: expect.objectContaining({ targetStockLevel: null, reorderLevel: 20 }) })
    )
  })

  it('passes a valid target stock level through on create', async () => {
    invokeTierAccess.mockResolvedValue({ drug: { id: 'drug-1' } })

    await addDrug({
      name: 'Amoxicillin 500mg',
      expiryDate: '2028-12-31',
      quantity: 8,
      price: 5,
      reorderLevel: 20,
      targetStockLevel: 60,
    })

    expect(invokeTierAccess).toHaveBeenCalledWith(
      expect.objectContaining({ drug: expect.objectContaining({ targetStockLevel: 60 }) })
    )
  })

  it('rejects a target stock level below the reorder level before calling tier-access, on create', async () => {
    await expect(
      addDrug({
        name: 'Amoxicillin 500mg',
        expiryDate: '2028-12-31',
        quantity: 8,
        price: 5,
        reorderLevel: 20,
        targetStockLevel: 12,
      })
    ).rejects.toThrow(/cannot be below the reorder level/)

    expect(invokeTierAccess).not.toHaveBeenCalled()
  })

  it('only updates target stock level when the caller includes it', async () => {
    invokeTierAccess.mockResolvedValue({ drug: { id: 'drug-1' } })

    await updateDrug('drug-1', {
      name: 'Amoxicillin 500mg',
      batchNumber: 'BT-001',
      expiryDate: '2028-12-31',
      quantity: 8,
      price: 5,
    })

    const [[call]] = invokeTierAccess.mock.calls
    expect(Object.prototype.hasOwnProperty.call(call.drug, 'targetStockLevel')).toBe(false)
  })

  it('rejects an updated target stock level below an updated reorder level in the same call', async () => {
    await expect(
      updateDrug('drug-1', {
        name: 'Amoxicillin 500mg',
        batchNumber: 'BT-001',
        expiryDate: '2028-12-31',
        quantity: 8,
        price: 5,
        reorderLevel: 20,
        targetStockLevel: 12,
      })
    ).rejects.toThrow(/cannot be below the reorder level/)

    expect(invokeTierAccess).not.toHaveBeenCalled()
  })

  it('clears the target stock level back to null', async () => {
    invokeTierAccess.mockResolvedValue({ drug: { id: 'drug-1' } })

    await updateDrug('drug-1', {
      name: 'Amoxicillin 500mg',
      batchNumber: 'BT-001',
      expiryDate: '2028-12-31',
      quantity: 8,
      price: 5,
      targetStockLevel: '',
    })

    expect(invokeTierAccess).toHaveBeenCalledWith(
      expect.objectContaining({ drug: expect.objectContaining({ targetStockLevel: null }) })
    )
  })
})
