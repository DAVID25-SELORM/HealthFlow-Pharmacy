import { useEffect, useMemo, useState } from 'react'
import { subscribeToHealthflowDataChanged } from '../lib/appEvents'
import { countNewEpharmacyOrders } from '../services/epharmacyOrderAlerts'

const REFRESH_MS = 60000

// One notification-bell item for pharmacists and administrators: online orders waiting for review.
// Refreshes every minute while the page is visible, and whenever app data changes.
export function useEpharmacyOrderAlerts({ enabled, organizationId }) {
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!enabled || !organizationId) {
      setCount(0)
      return undefined
    }
    let cancelled = false
    const load = async () => {
      const next = await countNewEpharmacyOrders(organizationId)
      if (!cancelled) setCount(next)
    }
    load()
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') load()
    }, REFRESH_MS)
    const unsubscribe = subscribeToHealthflowDataChanged(load)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      unsubscribe()
    }
  }, [enabled, organizationId])

  return useMemo(() => (count > 0
    ? [{
        id: 'epharmacy-new-orders',
        title: 'New online orders',
        description: `${count} order(s) are waiting for a pharmacist to review.`,
        count,
        path: '/e-pharmacy?tab=orders',
      }]
    : []), [count])
}
