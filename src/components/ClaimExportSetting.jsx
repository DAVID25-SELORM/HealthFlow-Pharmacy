import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { getNhiaApiSettings } from '../services/nhisService'
import { saveClaimExportSetting } from '../services/claimExportSettingsService'
import { isServedByOfflineServer } from '../services/branchServerApi'

const ALLOWED_ROLES = ['admin', 'pharmacist']

// NHIS-012: one switch for the whole pharmacy. When on, NHIS claim exports (CLAIM-it CXF) leave the
// prescription files out and no longer ask for them. Admins and pharmacists can change it.
export default function ClaimExportSetting() {
  const { role, organization } = useAuth()
  const { notify } = useNotification()
  const organizationId = organization?.id || ''
  const allowed = ALLOWED_ROLES.includes(role) && organization?.can_use_nhis === true
  const offline = isServedByOfflineServer()
  const [enabled, setEnabled] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!allowed || offline) return undefined
    let cancelled = false
    getNhiaApiSettings({ organizationId, forceRefresh: true })
      .then((settings) => {
        if (cancelled) return
        setEnabled(
          settings?.exportWithoutPrescriptionAttachments === true ||
          settings?.export_without_prescription_attachments === true
        )
        setLoaded(true)
      })
      .catch(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true }
  }, [allowed, offline, organizationId])

  if (!allowed) return null

  const handleChange = async (event) => {
    const next = event.target.checked
    setSaving(true)
    try {
      const saved = await saveClaimExportSetting({ organizationId, exportWithoutPrescriptionAttachments: next })
      setEnabled(saved.exportWithoutPrescriptionAttachments)
      notify(
        saved.exportWithoutPrescriptionAttachments
          ? 'Claims will now be exported without prescription files.'
          : 'Claims will be exported with their prescription files again.',
        'success'
      )
    } catch (error) {
      notify(error?.message || 'The export setting could not be saved. Try again.', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="settings-card settings-card--wide sg-facility" id="claim-export">
      <div className="card-icon">
        <Download size={24} />
      </div>
      <h3>Claim export</h3>
      <p className="settings-note">
        Choose whether the NHIS claims file you export for CLAIM-it includes the prescription files.
      </p>
      <label className="settings-checkbox-label">
        <input
          type="checkbox"
          checked={enabled}
          disabled={offline || !loaded || saving}
          onChange={handleChange}
        />
        Export claims without prescription files
      </label>
      <p className="settings-note">
        When this is on, claims are exported without prescription files and are not blocked for missing ones.
        NHIA may reject claims that have no prescription file, so only turn this on if your claims officer agrees.
        This applies to the whole pharmacy and to CLAIM-it file exports, not to direct submission.
      </p>
      {offline && (
        <p className="settings-note">
          This setting is changed online. The offline server will pick it up in a later offline update.
        </p>
      )}
    </div>
  )
}
