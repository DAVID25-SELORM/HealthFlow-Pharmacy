// EPHARM-002: what a facility's e-pharmacy registration becomes when it saves its own registration details.
// A facility can ask to be listed ("pending_review") but only a platform administrator approves ("registered").
export const getNextEpharmacyRegistrationStatus = ({
  currentStatus,
  enabled,
  credentialsChanged,
}: {
  currentStatus: string
  enabled: boolean
  credentialsChanged: boolean
}) => {
  if (currentStatus === 'suspended') {
    if (enabled) {
      throw new Error("This facility's e-pharmacy registration is suspended. Contact HealthFlow support.")
    }
    return 'suspended'
  }
  // Approved stays approved (even while switched off) until the licence, certificate or pharmacist number changes.
  if (currentStatus === 'registered' && !credentialsChanged) return 'registered'
  return enabled ? 'pending_review' : 'not_registered'
}
