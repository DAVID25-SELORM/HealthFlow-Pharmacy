import { supabase } from '../lib/supabase'

// AUTH-006: two-step sign-in with an authenticator app (a 6-digit code that changes every 30 seconds).
// This uses the sign-in service's own multi-factor feature; HealthFlow never stores the secret.

export const normalizeTwoStepCode = (value) => String(value || '').replace(/\D/g, '').slice(0, 6)

export const isValidTwoStepCode = (value) => /^\d{6}$/.test(normalizeTwoStepCode(value))

const unwrap = ({ data, error }) => {
  if (error) throw error
  return data
}

export const friendlyTwoStepError = (error) => {
  const message = String(error?.message || '')
  if (/invalid|incorrect|expired|mismatch/i.test(message)) {
    return 'That code did not work. Open your authenticator app, wait for a fresh code, and try again.'
  }
  if (/too many|rate/i.test(message)) {
    return 'Too many tries. Wait a minute, then try again.'
  }
  return message || 'Something went wrong. Try again.'
}

// What the person has proved so far. `needsCode` is true when they have set up two-step sign-in
// but have only entered their password in this session.
export const getTwoStepStatus = async () => {
  const data = unwrap(await supabase.auth.mfa.getAuthenticatorAssuranceLevel())
  return {
    needsCode: data?.nextLevel === 'aal2' && data?.currentLevel !== 'aal2',
    isOn: data?.nextLevel === 'aal2',
  }
}

export const listTwoStepFactors = async () => {
  const data = unwrap(await supabase.auth.mfa.listFactors())
  return (data?.totp || []).filter((factor) => factor.status === 'verified')
}

export const startTwoStepSetup = async () => {
  // Setups that were started but never finished would otherwise pile up and block a new one.
  const all = unwrap(await supabase.auth.mfa.listFactors())
  for (const factor of all?.all || []) {
    if (factor.factor_type === 'totp' && factor.status === 'unverified') {
      await supabase.auth.mfa.unenroll({ factorId: factor.id })
    }
  }
  const data = unwrap(await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `HealthFlow ${new Date().toISOString().slice(0, 10)}` }))
  return { factorId: data.id, qrCode: data.totp?.qr_code || '', secret: data.totp?.secret || '' }
}

// Used both to finish setup and to answer the code request at sign-in.
export const verifyTwoStepCode = async ({ factorId, code }) => {
  if (!factorId) throw new Error('Two-step sign-in is not set up for this account.')
  if (!isValidTwoStepCode(code)) throw new Error('Enter the 6-digit code from your authenticator app.')
  unwrap(await supabase.auth.mfa.challengeAndVerify({ factorId, code: normalizeTwoStepCode(code) }))
  return true
}

export const removeTwoStepFactor = async (factorId) => {
  unwrap(await supabase.auth.mfa.unenroll({ factorId }))
  return true
}
