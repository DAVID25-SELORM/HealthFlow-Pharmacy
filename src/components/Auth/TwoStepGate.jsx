import { useEffect, useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { friendlyTwoStepError, getTwoStepStatus, listTwoStepFactors, normalizeTwoStepCode, verifyTwoStepCode } from '../../services/twoStepService'
import './TwoStepGate.css'

// AUTH-006: someone who has set up two-step sign-in sees the workspace only after entering the code from their
// authenticator app. A check that cannot be completed (for example no connection) lets them through rather than
// locking a pharmacy out; the code is still required whenever the sign-in service can be reached.
export default function TwoStepGate({ children }) {
  const { session, signOut } = useAuth()
  const offline = Boolean(session?.offline)
  const userId = session?.user?.id || ''
  const [state, setState] = useState(offline || !userId ? 'open' : 'checking')
  const [factorId, setFactorId] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (offline || !userId) {
      setState('open')
      return undefined
    }
    let cancelled = false
    setState('checking')
    ;(async () => {
      try {
        const status = await getTwoStepStatus()
        if (!status.needsCode) {
          if (!cancelled) setState('open')
          return
        }
        const factors = await listTwoStepFactors()
        if (cancelled) return
        if (!factors[0]) {
          setState('open')
          return
        }
        setFactorId(factors[0].id)
        setState('code')
      } catch {
        if (!cancelled) setState('open')
      }
    })()
    return () => { cancelled = true }
  }, [offline, userId])

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await verifyTwoStepCode({ factorId, code })
      setCode('')
      setState('open')
    } catch (err) {
      setError(friendlyTwoStepError(err))
    } finally {
      setBusy(false)
    }
  }

  if (state === 'open') return children
  if (state === 'checking') {
    return <div className="two-step-gate"><p>Checking your sign-in...</p></div>
  }

  return (
    <div className="two-step-gate">
      <form className="two-step-card" onSubmit={submit}>
        <h2>Enter your sign-in code</h2>
        <p>Open your authenticator app and type the 6-digit code for HealthFlow.</p>
        <label htmlFor="two-step-code">6-digit code</label>
        <input
          id="two-step-code"
          name="twoStepCode"
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus
          maxLength={6}
          value={code}
          onChange={(event) => setCode(normalizeTwoStepCode(event.target.value))}
        />
        {error && <p className="two-step-error" role="alert">{error}</p>}
        <button className="btn btn-primary" type="submit" disabled={busy || code.length !== 6}>
          {busy ? 'Checking...' : 'Continue'}
        </button>
        <button className="btn btn-outline" type="button" onClick={() => void signOut()}>
          Sign out
        </button>
      </form>
    </div>
  )
}
