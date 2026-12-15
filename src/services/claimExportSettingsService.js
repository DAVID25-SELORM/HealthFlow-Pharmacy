import { invokeTierAccess } from './tierAccessService'

// Saves the pharmacy-wide "export claims without prescription files" switch.
// The server changes only this one setting, so a pharmacist can use it without
// being able to see or change the NHIA credentials.
export const saveClaimExportSetting = async ({ organizationId, exportWithoutPrescriptionAttachments }) => {
  if (typeof exportWithoutPrescriptionAttachments !== 'boolean') {
    throw new Error('Choose on or off for exporting claims without prescription files.')
  }
  const response = await invokeTierAccess({
    action: 'set_claim_export_setting',
    organizationId,
    exportWithoutPrescriptionAttachments,
  })
  return { exportWithoutPrescriptionAttachments: response?.exportWithoutPrescriptionAttachments === true }
}
