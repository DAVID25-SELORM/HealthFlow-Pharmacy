import { useEffect, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { getInsuranceProviders } from '../services/insuranceService'

/** Names of the active insurers this pharmacy has set up on the Insurers page (empty when none or unavailable). */
export const useConfiguredInsurerNames = () => {
  const { organization, profile } = useAuth()
  const organizationId = organization?.id || profile?.organization_id || null
  const [names, setNames] = useState([])

  useEffect(() => {
    let active = true
    getInsuranceProviders({ organizationId })
      .then((result) => {
        if (!active) return
        setNames((result.providers || []).filter((provider) => provider.is_active !== false).map((provider) => provider.name))
      })
      .catch(() => { if (active) setNames([]) })
    return () => { active = false }
  }, [organizationId])

  return names
}
