import { useEffect, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import Seo from '../components/Seo/Seo'
import PasswordVisibilityCheckbox from '../components/PasswordVisibilityCheckbox'
import { ArrowRight, BarChart3, Boxes, ClipboardCheck, Lock, Mail, Play, ShoppingBag, Users, Wifi } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useNotification } from '../context/NotificationContext'
import { isBranchServerEnabled } from '../services/branchServerApi'
import OfflineConnectionNotice from '../components/OfflineConnectionNotice'
import './Login.css'

const LOGIN_BUILD_STAMP = 'HF-2026-06-08-branch-sync-v1'

const hasRecoveryHint = () => {
  if (typeof window === 'undefined') {
    return false
  }

  const params = new URLSearchParams(window.location.search)
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  return params.get('mode') === 'recovery' || hash.get('type') === 'recovery'
}

const getRecoveryLinkError = () => {
  if (typeof window === 'undefined') {
    return ''
  }

  const params = new URLSearchParams(window.location.search)
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  const code = params.get('error_code') || hash.get('error_code')
  const description = params.get('error_description') || hash.get('error_description')

  if (!code && !description) {
    return ''
  }

  const readableDescription = description?.replace(/\+/g, ' ')
  if (code === 'otp_expired' || /expired|invalid/i.test(readableDescription || '')) {
    return 'This reset link has expired or has already been used. Request a fresh password reset link below.'
  }

  return readableDescription || 'This password reset link could not be verified. Request a fresh password reset link below.'
}

const Login = () => {
  const {
    signIn, signInOffline, signOut, requestPasswordReset, updatePassword,
    isAuthenticated, isConfigured, loading, passwordRecoveryError,
  } = useAuth()
  const { notify } = useNotification()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(() => getRecoveryLinkError())
  const [mode, setMode] = useState(() =>
    getRecoveryLinkError() ? 'reset' : hasRecoveryHint() ? 'new-password' : 'sign-in'
  )
  const offlineAvailable = isBranchServerEnabled()

  // The recovery code exchange happens asynchronously in AuthContext after
  // this page has already rendered in 'new-password' mode (based on the URL
  // alone). If that exchange fails — expired/used link, or opened in a
  // different browser than the one that requested it — isAuthenticated will
  // just stay false forever with no other signal, leaving the user stuck on
  // a "still being verified" message that never resolves. Surface the real
  // reason instead, and drop back to 'reset' mode so they can request a
  // fresh link right away.
  useEffect(() => {
    if (passwordRecoveryError && mode === 'new-password') {
      setError(passwordRecoveryError)
      setMode('reset')
    }
  }, [passwordRecoveryError, mode])

  if (isAuthenticated && mode !== 'new-password') {
    return <Navigate to="/dashboard" replace />
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setError('')

    try {
      setSubmitting(true)

      if (mode === 'reset') {
        if (!email.trim()) {
          setError('Email is required for password reset.')
          return
        }
        await requestPasswordReset(email)
        notify(
          'Password reset email sent. Open the link in your inbox or spam folder, then create a new password.',
          'success',
          6000
        )
        setMode('sign-in')
        return
      }

      if (mode === 'new-password') {
        if (loading) {
          setError('Your reset link is still being verified. Please wait a moment and try again.')
          return
        }

        if (!isAuthenticated) {
          // Verification has finished and there is no reset session to save the password to: the link expired, was
          // already used, or was opened in a way that dropped it. Waiting will not help, so ask for a fresh link.
          setError('This reset link is no longer active. Request a fresh link below and open it straight away.')
          setMode('reset')
          return
        }

        if (password.length < 6) {
          setError('New password must be at least 6 characters.')
          return
        }

        if (password !== confirmPassword) {
          setError('The two password entries do not match.')
          return
        }

        await updatePassword(password)
        notify('Password updated successfully. Please sign in with your new password.', 'success')
        await signOut('PASSWORD_CHANGED').catch(() => null)
        setPassword('')
        setConfirmPassword('')
        setMode('sign-in')
        navigate('/login', { replace: true })
        return
      }

      if (!email.trim() || !password.trim()) {
        setError(mode === 'offline' ? 'Email and offline PIN are required.' : 'Email and password are required.')
        return
      }

      if (mode === 'offline') {
        if (!/^\d{6,12}$/.test(password)) {
          setError('Offline PIN must contain 6 to 12 digits.')
          return
        }
        await signInOffline(email, password)
      } else {
        await signIn(email, password)
      }
    } catch (authError) {
      setError(authError.message || 'Unable to sign in. Please check your credentials.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="login-page">
      <Seo
        title="Sign In"
        description="Sign in to HealthFlow — the pharmacy, claims, NHIS, inventory, and facility operations platform."
        path="/login"
      />
      <section className="login-showcase" aria-label="HealthFlow overview">
        <div className="login-showcase-top">Trusted by pharmacies across Ghana <span aria-label="Ghana">🇬🇭</span></div>
        <img src="/app-logo-display.jpg" alt="HealthFlow" className="login-showcase-logo" />
        <span className="login-kicker">Pharmacy management system</span>
        <h2>Run your pharmacy smarter.</h2>
        <p>HealthFlow helps pharmacies deliver better care with powerful tools for sales, inventory, NHIS claims, reporting and more.</p>
        <div className="login-feature-grid">
          {[
            [ShoppingBag, 'Point of Sale', 'Fast, reliable and easy to use'],
            [BarChart3, 'Reports & Analytics', 'Make informed decisions'],
            [Boxes, 'Inventory Management', 'Real-time stock control'],
            [Users, 'Staff & Operations', 'Manage your team with ease'],
            [ClipboardCheck, 'NHIS Claims', 'Built for Ghana’s NHIS'],
            [Wifi, 'Offline Mode', 'Keep working, even offline'],
          ].map(([Icon, title, detail]) => <div key={title}><Icon /><span><strong>{title}</strong><small>{detail}</small></span></div>)}
        </div>
        <div className="login-showcase-photo" aria-hidden="true" />
        <div className="login-proof-points" aria-label="HealthFlow benefits">
          <span><strong>500+</strong> pharmacies</span>
          <span><strong>Better care</strong> for healthier communities</span>
          <span><strong>Trusted</strong> Ghana-made healthcare software</span>
        </div>
      </section>
      <div className="login-card">
        <img
          src="/app-logo-display.jpg"
          alt="HealthFlow logo"
          className="auth-brand-logo"
          width="640"
          height="320"
          fetchPriority="high"
        />
        <span className="login-welcome">Welcome back 👋</span><h1>{mode === 'sign-in' ? 'Sign in to HealthFlow' : 'HealthFlow'}</h1>
        <p className="subtitle">
          {mode === 'reset'
            ? 'Enter your email to receive a reset link'
            : mode === 'new-password'
              ? 'Create a new password for your account'
              : 'Sign in to manage pharmacy and facility operations'}
        </p>
        <OfflineConnectionNotice />
        <p className="login-build-stamp">Build {LOGIN_BUILD_STAMP}</p>

        {!isConfigured && mode !== 'offline' && (
          <div className="login-alert">HealthFlow Cloud credentials are not configured in your .env file.</div>
        )}

        {error && <div className="login-alert">{error}</div>}

        <form onSubmit={handleSubmit} className="login-form">
          {mode === 'new-password' && loading && (
            <div className="login-info">Verifying your password reset link...</div>
          )}

          {mode !== 'new-password' && (
            <label>
              Email
              <div className="input-wrap">
                <Mail size={16} />
                <input
                  id="login-email"
                  name="email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  required
                />
              </div>
            </label>
          )}

          {mode !== 'reset' && (
            <label>
              {mode === 'new-password' ? 'New Password' : mode === 'offline' ? 'Offline PIN' : 'Password'}
              <div className="input-wrap">
                <Lock size={16} />
                <input
                  id={mode === 'new-password' ? 'login-new-password' : mode === 'offline' ? 'login-offline-pin' : 'login-password'}
                  name={mode === 'new-password' ? 'newPassword' : mode === 'offline' ? 'offlinePin' : 'password'}
                  type={mode !== 'offline' && showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'new-password' ? 'Enter new password' : mode === 'offline' ? 'Enter your device PIN' : 'Enter password'}
                  autoComplete={mode === 'new-password' ? 'new-password' : mode === 'offline' ? 'one-time-code' : 'current-password'}
                  inputMode={mode === 'offline' ? 'numeric' : undefined}
                  required
                />
              </div>
              {mode !== 'offline' && (
                <PasswordVisibilityCheckbox
                  id="login-password-visibility"
                  visible={showPassword}
                  onChange={setShowPassword}
                />
              )}
            </label>
          )}

          {mode === 'new-password' && (
            <label>
              Confirm New Password
              <div className="input-wrap">
                <Lock size={16} />
                <input
                  id="login-confirm-password"
                  name="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  autoComplete="new-password"
                  required
                />
              </div>
              <PasswordVisibilityCheckbox
                id="login-confirm-password-visibility"
                visible={showConfirmPassword}
                onChange={setShowConfirmPassword}
              />
            </label>
          )}

          <button
            type="submit"
            disabled={submitting || (mode !== 'offline' && !isConfigured) || (mode === 'new-password' && loading)}
          >
            {submitting
              ? 'Please wait...'
              : mode === 'reset'
                ? 'Send Password Reset Link'
                : mode === 'new-password'
                  ? 'Update Password'
                  : mode === 'offline'
                    ? 'Sign in offline'
                    : 'Sign in'}
          </button>

          {mode !== 'new-password' && mode !== 'offline' && (
            <button
              type="button"
              className="text-btn"
              onClick={() => {
                setError('')
                setMode((current) => (current === 'sign-in' ? 'reset' : 'sign-in'))
              }}
            >
              {mode === 'sign-in' ? 'Forgot password?' : 'Back to sign in'}
            </button>
          )}
          {mode === 'sign-in' && offlineAvailable && (
            <button
              type="button"
              className="text-btn"
              onClick={() => {
                setError('')
                setPassword('')
                setMode('offline')
              }}
            >
              Sign in with offline PIN
            </button>
          )}
          {mode === 'offline' && (
            <button
              type="button"
              className="text-btn"
              onClick={() => {
                setError('')
                setPassword('')
                setMode('sign-in')
              }}
            >
              Back to online sign in
            </button>
          )}
        </form>

        {mode === 'sign-in' && (
          <div className="customer-entry">
            <div className="customer-entry-divider">
              <span>For customers</span>
            </div>
            <Link to="/shop" className="customer-entry-link">
              <span className="customer-entry-icon" aria-hidden="true">
                <ShoppingBag size={20} />
              </span>
              <span className="customer-entry-copy">
                <strong>Shop for medicines</strong>
                <small>Browse available medicines from licensed pharmacies</small>
              </span>
              <ArrowRight size={19} aria-hidden="true" />
            </Link>
          </div>
        )}
        {mode === 'sign-in' && <Link to="/demo" className="customer-entry-link demo-entry-link" aria-label="Try the HealthFlow live demo"><span className="customer-entry-icon" aria-hidden="true"><Play size={17} fill="currentColor" /></span><span className="customer-entry-copy"><strong>Try Live Demo</strong><small>No account required. Explore HealthFlow with fictional data.</small></span><ArrowRight size={19} aria-hidden="true" /></Link>}
        <p className="login-terms-note">
          By signing in, you agree to the <Link to="/terms">HealthFlow Terms and Conditions</Link>.
        </p>
        <p className="powered-by">
          Powered by{' '}
          <a href="https://neondigitaltechnologies.com" target="_blank" rel="noreferrer">
            Daventra Technologies
          </a>
        </p>
      </div>
    </div>
  )
}

export default Login
