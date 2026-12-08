import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getUserBranchIdsByUserIds: vi.fn(),
  getBranchUserIds: vi.fn(async () => []),
  recordCashbookMovementIfSessionOpen: vi.fn(),
  addShiftMovement: vi.fn(),
  rpc: vi.fn(),
  tryLogAuditEvent: vi.fn(),
}))

vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: mocks.rpc,
    from: mocks.from,
  },
}))

vi.mock('./auditService', () => ({
  tryLogAuditEvent: mocks.tryLogAuditEvent,
}))

vi.mock('./branchService', () => ({
  getUserBranchIdsByUserIds: mocks.getUserBranchIdsByUserIds,
  getBranchUserIds: mocks.getBranchUserIds,
}))

vi.mock('./cashbookService', () => ({
  recordCashbookMovementIfSessionOpen: mocks.recordCashbookMovementIfSessionOpen,
}))

vi.mock('./shiftService', () => ({
  addShiftMovement: mocks.addShiftMovement,
}))

import { createSale, getAllSales, getRecentSales, refundSale } from './salesService'

describe('salesService.createSale', () => {
  let errorSpy
  let warnSpy

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.tryLogAuditEvent.mockResolvedValue(undefined)
    mocks.getUserBranchIdsByUserIds.mockResolvedValue({})
    mocks.recordCashbookMovementIfSessionOpen.mockResolvedValue(undefined)
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    errorSpy.mockRestore()
    warnSpy.mockRestore()
  })

  it('rejects unsupported payment methods before calling Supabase', async () => {
    await expect(
      createSale({
        items: [{ drugId: 'drug-1', name: 'Paracetamol', quantity: 1, price: 12 }],
        paymentMethod: 'crypto',
        shiftId: 'shift-1',
      })
    ).rejects.toThrow('Payment method must be one of: cash, momo, insurance, card.')

    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('does not fall back to the legacy flow when the sale RPC fails with a real backend error', async () => {
    const rpcError = {
      code: '23514',
      message: 'Insufficient stock for Paracetamol 500mg.',
    }

    mocks.rpc.mockResolvedValue({
      data: null,
      error: rpcError,
    })

    await expect(
      createSale({
        items: [{ drugId: 'drug-1', name: 'Paracetamol 500mg', quantity: 2, price: 12 }],
        paymentMethod: 'cash',
        amountPaid: 24,
        shiftId: 'shift-1',
      })
    ).rejects.toEqual(rpcError)

    expect(mocks.from).not.toHaveBeenCalled()
  })

  it('does not write sales directly when the secure sale RPC is missing', async () => {
    const rpcError = {
      code: 'PGRST202',
      message: 'Could not find the function public.create_sale_transaction(jsonb).',
    }

    mocks.rpc.mockResolvedValue({
      data: null,
      error: rpcError,
    })

    await expect(
      createSale({
        items: [{ drugId: 'drug-1', name: 'Paracetamol 500mg', quantity: 2, price: 12.5 }],
        paymentMethod: 'card',
        amountPaid: 0,
        soldBy: 'user-1',
        shiftId: 'shift-1',
      })
    ).rejects.toEqual(rpcError)

    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.tryLogAuditEvent).not.toHaveBeenCalled()
  })

  it('does not write sales directly when the secure sale RPC hits a sale number conflict', async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        code: '23505',
        message: 'duplicate key value violates unique constraint "sales_sale_number_key"',
      },
    })

    await expect(
      createSale({
        items: [{ drugId: 'drug-1', name: 'Paracetamol 500mg', quantity: 1, price: 10 }],
        paymentMethod: 'cash',
        amountPaid: 10,
        soldBy: 'user-1',
        shiftId: 'shift-1',
      })
    ).rejects.toThrow('Sale number conflict. Please try completing the sale again.')

    expect(mocks.from).not.toHaveBeenCalled()
    expect(mocks.tryLogAuditEvent).not.toHaveBeenCalled()
  })

  it('syncs cash patient top-ups from insurance sales to shift and cashbook', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        sale_id: 'sale-ins-1',
        sale_number: 'SAL-000555',
      },
      error: null,
    })
    mocks.getUserBranchIdsByUserIds.mockResolvedValue({
      'user-1': 'branch-1',
    })

    await expect(
      createSale({
        items: [{ drugId: 'drug-1', name: 'Insured Drug', quantity: 1, price: 100 }],
        patientId: 'patient-1',
        paymentMethod: 'insurance',
        soldBy: 'user-1',
        shiftId: 'shift-1',
        organizationId: 'org-1',
        branchId: 'branch-1',
        insuranceCoveredAmount: 70,
        insuranceTopUpAmount: 30,
        insuranceTopUpPaymentMethod: 'cash',
      })
    ).resolves.toEqual({
      sale: {
        id: 'sale-ins-1',
        sale_number: 'SAL-000555',
      },
      saleNumber: 'SAL-000555',
    })

    expect(mocks.rpc).toHaveBeenCalledWith('create_sale_transaction', {
      sale_payload: expect.objectContaining({
        payment_method: 'insurance',
        insurance_covered_amount: 70,
        insurance_top_up_amount: 30,
        insurance_top_up_payment_method: 'cash',
      }),
    })
    expect(mocks.recordCashbookMovementIfSessionOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: 'branch-1',
        entryType: 'sale_cash',
        sourceType: 'sale',
        sourceId: 'sale-ins-1',
        amount: 30,
        direction: 'in',
        description: 'Insurance cash top-up SAL-000555',
      })
    )
    expect(mocks.addShiftMovement).toHaveBeenCalledWith(
      expect.objectContaining({
        shiftId: 'shift-1',
        organizationId: 'org-1',
        branchId: 'branch-1',
        movementType: 'sale_cash',
        sourceType: 'sale',
        sourceId: 'sale-ins-1',
        amount: 30,
        direction: 'in',
        description: 'Insurance cash top-up SAL-000555',
      })
    )
  })
})

describe('salesService.refundSale', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.tryLogAuditEvent.mockResolvedValue(undefined)
    mocks.recordCashbookMovementIfSessionOpen.mockResolvedValue(undefined)
  })

  it('rejects refunds for staff without refund permission', async () => {
    await expect(
      refundSale({
        saleId: 'sale-1',
        role: 'pharmacist',
        canRefund: false,
      })
    ).rejects.toThrow('Only admins or staff granted refund permission can process refunds.')

    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('calls refund_sale_transaction for pharmacy admin roles', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        sale_id: 'sale-1',
        sale_number: 'SAL-000321',
        payment_status: 'refunded',
      },
      error: null,
    })

    await expect(
      refundSale({
        saleId: 'sale-1',
        reason: 'Wrong bill',
        role: 'admin',
      })
    ).resolves.toEqual({
      sale_id: 'sale-1',
      sale_number: 'SAL-000321',
      payment_status: 'refunded',
    })

    expect(mocks.rpc).toHaveBeenCalledWith('refund_sale_transaction', {
      p_sale_id: 'sale-1',
      p_reason: 'Wrong bill',
    })
  })

  it('calls refund_sale_transaction for staff with refund permission', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        sale_id: 'sale-2',
        sale_number: 'SAL-000322',
        payment_status: 'refunded',
      },
      error: null,
    })

    await expect(
      refundSale({
        saleId: 'sale-2',
        role: 'assistant',
        canRefund: true,
      })
    ).resolves.toEqual({
      sale_id: 'sale-2',
      sale_number: 'SAL-000322',
      payment_status: 'refunded',
    })
  })

  it('syncs cash refunds to the cashbook when the refund RPC returns a cash amount', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        sale_id: 'sale-3',
        sale_number: 'SAL-000323',
        payment_status: 'refunded',
        branch_id: 'branch-1',
        refund_cash_amount: 45,
        refunded_by: 'user-1',
      },
      error: null,
    })

    await refundSale({
      saleId: 'sale-3',
      reason: 'Returned item',
      role: 'admin',
    })

    expect(mocks.recordCashbookMovementIfSessionOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        branchId: 'branch-1',
        entryType: 'refund_cash',
        sourceType: 'refund',
        sourceId: 'sale-3',
        amount: 45,
        direction: 'out',
        description: 'Cash refund SAL-000323',
        createdBy: 'user-1',
      })
    )
  })
})

describe('sales reads are limited to one branch when asked (BRANCH-001)', () => {
  const makeQuery = (result = { data: [], error: null }) => {
    const query = {}
    for (const method of ['select', 'order', 'gte', 'lte', 'eq', 'limit', 'range']) {
      query[method] = vi.fn(() => query)
    }
    query.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject)
    return query
  }

  beforeEach(() => {
    mocks.from.mockReset()
  })

  it('filters recent sales by branch', async () => {
    const query = makeQuery()
    mocks.from.mockReturnValue(query)

    await getRecentSales(5, { branchId: 'branch-b' })

    expect(query.eq).toHaveBeenCalledWith('payment_status', 'completed')
    expect(query.eq).toHaveBeenCalledWith('branch_id', 'branch-b')
  })

  it('does not filter recent sales when no branch is given', async () => {
    const query = makeQuery()
    mocks.from.mockReturnValue(query)

    await getRecentSales(5)
    await getRecentSales(5, { branchId: '' })

    expect(query.eq.mock.calls.filter(([column]) => column === 'branch_id')).toHaveLength(0)
  })

  it('filters sales history by branch and leaves it alone otherwise', async () => {
    const scoped = makeQuery()
    mocks.from.mockReturnValueOnce(scoped)
    await getAllSales({ paymentStatus: 'completed', branchId: 'branch-b' })
    expect(scoped.eq).toHaveBeenCalledWith('branch_id', 'branch-b')

    const unscoped = makeQuery()
    mocks.from.mockReturnValueOnce(unscoped)
    await getAllSales({ paymentStatus: 'completed' })
    expect(unscoped.eq.mock.calls.filter(([column]) => column === 'branch_id')).toHaveLength(0)
  })

  it('counts old sales with no branch under the seller branch', async () => {
    mocks.getBranchUserIds.mockResolvedValueOnce(['seller-1'])
    const query = makeQuery()
    query.or = vi.fn(() => query)
    mocks.from.mockReturnValue(query)

    await getAllSales({ branchId: 'branch-b' })

    expect(query.or).toHaveBeenCalledWith('branch_id.eq.branch-b,and(branch_id.is.null,sold_by.in.(seller-1))')
  })

  const saleRows = (from, count) => Array.from({ length: count }, (_, index) => ({ id: `sale-${from + index}` }))

  it('reads past the 1,000-row limit, with the same filters on every page', async () => {
    const first = makeQuery({ data: saleRows(0, 1000), error: null })
    // The last row of page one appears again: a sale arrived while paging.
    const second = makeQuery({ data: saleRows(999, 501), error: null })
    mocks.from.mockReturnValueOnce(first).mockReturnValueOnce(second)

    const sales = await getAllSales({ paymentStatus: 'completed', branchId: 'branch-b' })

    expect(sales).toHaveLength(1500)
    expect(new Set(sales.map((sale) => sale.id)).size).toBe(1500)
    expect(first.range).toHaveBeenCalledWith(0, 999)
    expect(second.range).toHaveBeenCalledWith(1000, 1999)
    expect(second.eq).toHaveBeenCalledWith('payment_status', 'completed')
    expect(second.eq).toHaveBeenCalledWith('branch_id', 'branch-b')
    expect(second.order).toHaveBeenCalledWith('id', { ascending: false })
  })

  it('fails instead of returning part of the sales when a later page cannot be read', async () => {
    mocks.from
      .mockReturnValueOnce(makeQuery({ data: saleRows(0, 1000), error: null }))
      .mockReturnValueOnce(makeQuery({ data: null, error: new Error('page two failed') }))

    await expect(getAllSales()).rejects.toThrow('page two failed')
  })
})
