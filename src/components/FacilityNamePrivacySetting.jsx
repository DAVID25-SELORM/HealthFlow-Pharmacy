import { useEffect, useState } from 'react'
import { EyeOff } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { getNhiaApiSettings } from '../services/nhisService'
import { saveFacilityNamePrivacy } from '../services/facilityNamePrivacyService'
import { isServedByOfflineServer } from '../services/branchServerApi'

const ALLOWED_ROLES = ['admin', 'pharmacist']

// NHIS-013: one switch for the whole pharmacy. When on, other pharmacies see "Another participating
// HealthFlow facility" instead of this pharmacy's name in refill alerts, and this pharmacy no longer
// sees theirs. Only the name is affected. Admins and pharmacists can change it.
export default function FacilityNamePrivacySetting() {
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
        setEnabled(settings?.hideFacilityNameInRefillAlerts === true || settings?.hide_facility_name_in_refill_alerts === true)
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
      const saved = await saveFacilityNamePrivacy({ organizationId, hideFacilityNameInRefillAlerts: next })
      setEnabled(saved.hideFacilityNameInRefillAlerts)
      notify(
        saved.hideFacilityNameInRefillAlerts
          ? 'Your pharmacy name is now private in refill alerts, and other pharmacies\' names are hidden from you.'
          : 'Pharmacy names are shown in refill alerts again.',
        'success'
      )
    } catch (error) {
      notify(error?.message || 'The privacy setting could not be saved. Try again.', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="settings-card settings-card--wide sg-facility" id="facility-name-privacy">
      <div className="card-icon">
        <EyeOff size={24} />
      </div>
      <h3>Pharmacy name privacy</h3>
      <p className="settings-note">
        Choose whether other pharmacies can see your pharmacy name when a patient is checked for an early refill.
      </p>
      <label className="settings-checkbox-label">
        <input
          type="checkbox"
          checked={enabled}
          disabled={offline || !loaded || saving}
          onChange={handleChange}
        />
        Keep my pharmacy name private in refill alerts
      </label>
      <p className="settings-note">
        When this is on, other pharmacies see &quot;Another participating HealthFlow facility&quot; instead of your name,
        and you also no longer see other pharmacies&apos; names. If either pharmacy has it on, the name is hidden on both sides.
        Medicines, dates and the early-refill checks stay exactly the same. This applies to the whole pharmacy and to NHIS patients only.
      </p>
      {offline && (
        <p className="settings-note">
          This setting is changed online. The offline server will pick it up in a later offline update.
        </p>
      )}
    </div>
  )
}
