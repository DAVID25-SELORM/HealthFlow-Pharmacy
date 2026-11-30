import { useCallback, useEffect, useRef, useState } from 'react'
import NhisEarlyRefillApproval from '../components/NhisEarlyRefillApproval'
import { approveNhisEarlyRefill, getNhisEarlyRefillStatus } from '../services/nhisEarlyRefillApprovalService'
import { NHIS_EARLY_REFILL_MESSAGES, assessNhisEarlyRefillAlerts } from '../utils/nhisEarlyRefillServing'

const notCleared = (outcome, message = '') => ({ cleared: false, outcome, message })

// Called when the coverage check has found an earlier supply. Resolves to whether serving may go ahead: it was already
// allowed, or the signed-in person allows it now. `outcome: 'unavailable'` means the page should block as before.
export const useNhisEarlyRefillClearance = ({ canApprove, needsApproverMessage = NHIS_EARLY_REFILL_MESSAGES.needsApprover }) => {
  const [request, setRequest] = useState(null)
  const pendingRef = useRef(null)

  const settle = useCallback((result) => {
    const resolve = pendingRef.current
    pendingRef.current = null
    setRequest(null)
    resolve?.(result)
  }, [])

  // Leaving the page must not leave a save waiting for ever.
  useEffect(() => () => {
    pendingRef.current?.(notCleared('cancelled', NHIS_EARLY_REFILL_MESSAGES.cancelled))
    pendingRef.current = null
  }, [])

  const requestEarlyRefillClearance = useCallback(async ({ alerts, supply }) => {
    const assessment = assessNhisEarlyRefillAlerts(alerts)
    if (!assessment.allowable) return notCleared('blocked', assessment.message)

    let status
    try {
      status = await getNhisEarlyRefillStatus(supply)
    } catch (error) {
      console.warn('[NHIS] Early refill status check failed.', { code: error?.code || null })
      return notCleared('unavailable')
    }
    if (!status.available) return notCleared('unavailable')
    if (status.approved) return { cleared: true, outcome: 'approved_already', message: '' }
    if (!canApprove) return notCleared('needs_approver', needsApproverMessage)
    if (pendingRef.current) return notCleared('cancelled', NHIS_EARLY_REFILL_MESSAGES.cancelled)

    return await new Promise((resolve) => {
      pendingRef.current = resolve
      setRequest({ alerts, supply })
    })
  }, [canApprove, needsApproverMessage])

  const earlyRefillDialog = request ? (
    <NhisEarlyRefillApproval
      supply={request.supply}
      alerts={request.alerts}
      onCancel={() => settle(notCleared('cancelled', NHIS_EARLY_REFILL_MESSAGES.cancelled))}
      onApprove={async (decision) => {
        await approveNhisEarlyRefill(request.supply, decision)
        settle({ cleared: true, outcome: 'approved', message: '' })
      }}
    />
  ) : null

  return { requestEarlyRefillClearance, earlyRefillDialog }
}
