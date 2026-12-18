import { invokeTierAccess } from './tierAccessService'

// Saves the pharmacy-wide "keep my pharmacy name private in refill alerts" switch.
// The server changes only this one setting, so a pharmacist can use it without
// being able to see or change the NHIA credentials.
export const saveFacilityNamePrivacy = async ({ organizationId, hideFacilityNameInRefillAlerts }) => {
  if (typeof hideFacilityNameInRefillAlerts !== 'boolean') {
    throw new Error('Choose on or off for keeping the pharmacy name private.')
  }
  const response = await invokeTierAccess({
    action: 'set_facility_name_privacy',
    organizationId,
    hideFacilityNameInRefillAlerts,
  })
  return { hideFacilityNameInRefillAlerts: response?.hideFacilityNameInRefillAlerts === true }
}
