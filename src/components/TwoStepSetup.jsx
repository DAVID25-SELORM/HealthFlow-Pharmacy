import { useCallback, useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { requestAppConfirmation } from '../utils/appDialog'
import {
  friendlyTwoStepError,
  listTwoStepFactors,
  normalizeTwoStepCode,
  removeTwoStepFactor,
  startTwoStepSetup,
  verifyTwoStepCode,
} from '../services/twoStepService'
import './TwoStepSetup.css'

const RECOMMENDED_ROLES = ['admin', 'super_admin']

// AUTH-006: turn two-step sign-in on or off for the signed-in person. Administrators are asked to turn it on.
export default function TwoStepSetup() {
  const { session, role } = useAuth()
  const { notify } = useNotification()
  const [factors, setFactors] = useState(null)
  const [setup, setSetup] = useState(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      setFactors(await listTwoStepFactors())
    } catch {
      setFactors([])
    }
  }, [])

  useEffect(() => {
    if (session && !session.offline) void load()
  }, [session, load])

  if (!session || session.offline) {
    return <p className="two-step-note">Two-step sign-in is managed when you are connected to HealthFlow Cloud.</p>
  }
  if (factors === null) return <p className="two-step-note">Checking...</p>

  const isOn = factors.length > 0

  const begin = async () => {
    setBusy(true)
    setError('')
    try {
      setSetup(await startTwoStepSetup())
      setCode('')
    } catch (err) {
      setError(friendlyTwoStepError(err))
    } finally {
      setBusy(false)
    }
  }

  const finish = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await verifyTwoStepCode({ factorId: setup.factorId, code })
      setSetup(null)
      setCode('')
      notify('Two-step sign-in is on.', 'success')
      await load()
    } catch (err) {
      setError(friendlyTwoStepError(err))
    } finally {
      setBusy(false)
    }
  }

  const turnOff = async () => {
    const confirmed = await requestAppConfirmation({
      title: 'Turn off two-step sign-in?',
      warning: 'Your account will be protected by your password alone.',
      confirmText: 'Turn off',
    })
    if (!confirmed) return
    setBusy(true)
    setError('')
    try {
      for (const factor of factors) await removeTwoStepFactor(factor.id)
      notify('Two-step sign-in is off.', 'success')
      await load()
    } catch (err) {
      setError(friendlyTwoStepError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="two-step-setup">
      <p className="two-step-status">
        <ShieldCheck size={16} />
        {isOn ? 'Two-step sign-in is on for your account.' : 'Two-step sign-in is off.'}
      </p>
      {!isOn && RECOMMENDED_ROLES.includes(String(role || '').toLowerCase()) && !setup && (
        <p className="two-step-note two-step-recommend">
          Administrators can open the whole pharmacy, so please turn this on. You will need an authenticator app on your phone
          (for example Google Authenticator or Microsoft Authenticator).
        </p>
      )}
      {!isOn && !setup && (
        <button type="button" className="btn btn-primary" onClick={begin} disabled={busy}>Turn on two-step sign-in</button>
      )}
      {setup && (
        <form onSubmit={finish} className="two-step-form">
          <ol>
            <li>Open your authenticator app and add an account by scanning this picture.</li>
            <li>Type the 6-digit code the app shows.</li>
          </ol>
          {setup.qrCode && <img className="two-step-qr" src={setup.qrCode} alt="Scan this with your authenticator app" />}
          {setup.secret && (
            <p className="two-step-note">Cannot scan? Type this key into the app instead: <code>{setup.secret}</code></p>
          )}
          <input
            name="twoStepSetupCode"
            aria-label="6-digit code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(event) => setCode(normalizeTwoStepCode(event.target.value))}
          />
          <div className="two-step-actions">
            <button type="submit" className="btn btn-primary" disabled={busy || code.length !== 6}>Confirm</button>
            <button type="button" className="btn btn-outline" onClick={() => setSetup(null)} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}
      {isOn && (
        <button type="button" className="btn btn-outline" onClick={turnOff} disabled={busy}>Turn off</button>
      )}
      {error && <p className="two-step-error" role="alert">{error}</p>}
    </div>
  )
}
