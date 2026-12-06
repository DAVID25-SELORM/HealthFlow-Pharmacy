import crypto from 'node:crypto'
import { createId, db, getBranchMeta, nowIso, parseJson, setBranchMeta } from './db.js'

const MAX_FAILED_ATTEMPTS = 5
const LOCKOUT_MINUTES = 15
const PIN_PATTERN = /^[0-9]{6,12}$/
const PASSWORD_MIN_LENGTH = 6
const PASSWORD_MAX_LENGTH = 256
const PASSWORD_LOGIN_META_KEY = 'offline_password_login'
const offlineAuthError = (message, status) => Object.assign(new Error(message), { status })

const selectUserById = db.prepare('SELECT * FROM users WHERE id = ?')
const selectUserByEmail = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?) LIMIT 1')
const listUsers = db.prepare(`
  SELECT id, email, full_name, role, assigned_roles_json, organization_id, branch_id,
         permissions_json, is_active,
         offline_access_enabled, offline_pin_updated_at, offline_failed_attempts,
         offline_locked_until, offline_password_hash, offline_password_updated_at,
         offline_access_revoked
  FROM users
  ORDER BY full_name, email
`)
const updatePin = db.prepare(`
  UPDATE users
  SET offline_pin_salt = ?, offline_pin_hash = ?, offline_pin_updated_at = ?,
      offline_failed_attempts = 0, offline_locked_until = NULL
  WHERE id = ?
`)
const updatePassword = db.prepare(`
  UPDATE users
  SET offline_password_salt = ?, offline_password_hash = ?, offline_password_updated_at = ?,
      offline_failed_attempts = 0, offline_locked_until = NULL
  WHERE id = ?
`)
const clearPassword = db.prepare(`
  UPDATE users
  SET offline_password_salt = NULL, offline_password_hash = NULL, offline_password_updated_at = NULL
  WHERE id = ?
`)
const setRevoked = db.prepare('UPDATE users SET offline_access_revoked = ? WHERE id = ?')
const updateAccess = db.prepare(`
  UPDATE users
  SET offline_access_enabled = ?,
      offline_pin_salt = CASE WHEN ? = 0 THEN NULL ELSE offline_pin_salt END,
      offline_pin_hash = CASE WHEN ? = 0 THEN NULL ELSE offline_pin_hash END,
      offline_pin_updated_at = CASE WHEN ? = 0 THEN NULL ELSE offline_pin_updated_at END,
      offline_failed_attempts = 0,
      offline_locked_until = NULL
  WHERE id = ?
`)
const clearPin = db.prepare(`
  UPDATE users
  SET offline_pin_salt = NULL, offline_pin_hash = NULL, offline_pin_updated_at = NULL,
      offline_failed_attempts = 0, offline_locked_until = NULL
  WHERE id = ?
`)
const recordFailure = db.prepare(`
  UPDATE users
  SET offline_failed_attempts = ?,
      offline_locked_until = ?
  WHERE id = ?
`)
const clearFailures = db.prepare(`
  UPDATE users SET offline_failed_attempts = 0, offline_locked_until = NULL WHERE id = ?
`)
const insertAudit = db.prepare(`
  INSERT INTO local_audit_logs (
    id, event_type, actor_user_id, target_user_id, success, detail, ip_address, created_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`)
const listAudit = db.prepare(`
  SELECT * FROM local_audit_logs
  ORDER BY created_at DESC
  LIMIT ?
`)

const getFacilityServerId = () => {
  let serverId = getBranchMeta('offline_auth_server_id')
  if (!serverId) {
    serverId = crypto.randomUUID()
    setBranchMeta('offline_auth_server_id', serverId)
  }
  return serverId
}

const hashPin = (pin, salt) =>
  crypto.scryptSync(`${getFacilityServerId()}:${pin}`, salt, 32).toString('base64')

// A password verifier is slower to compute than a PIN one because a password is easier to guess than a long random
// number would be, and it is bound to this facility server so it cannot be moved to another one.
const hashPassword = (password, salt) =>
  crypto.scryptSync(`${getFacilityServerId()}:password:${password}`, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
    .toString('base64')

// Offline sign-in with the normal password is on unless an administrator has turned it off for this pharmacy.
export const isOfflinePasswordLoginEnabled = () => getBranchMeta(PASSWORD_LOGIN_META_KEY) !== '0'

export const setOfflinePasswordLoginEnabled = ({ enabled, actorUserId = null, ipAddress = '' }) => {
  setBranchMeta(PASSWORD_LOGIN_META_KEY, enabled ? '1' : '0')
  audit({
    eventType: enabled ? 'offline_password_login.enabled' : 'offline_password_login.disabled',
    actorUserId, success: true, ipAddress,
  })
  return isOfflinePasswordLoginEnabled()
}

const safeEqual = (left, right) => {
  const leftBuffer = Buffer.from(String(left || ''), 'base64')
  const rightBuffer = Buffer.from(String(right || ''), 'base64')
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer)
}

const audit = ({ eventType, actorUserId = null, targetUserId = null, success, detail = '', ipAddress = '' }) => {
  insertAudit.run(
    createId(), eventType, actorUserId, targetUserId, success ? 1 : 0,
    String(detail || '').slice(0, 500), String(ipAddress || '').slice(0, 100), nowIso()
  )
}

export const recordLocalAuditEvent = ({
  eventType,
  actorUserId = null,
  targetId = null,
  success = true,
  detail = '',
  ipAddress = '',
}) => audit({
  eventType,
  actorUserId,
  targetUserId: targetId,
  success,
  detail,
  ipAddress,
})

const publicUser = (row) => {
  const organizations = parseJson(getBranchMeta('organization_snapshot'), []) || []
  const branches = parseJson(getBranchMeta('branches_snapshot'), []) || []
  return ({
  id: row.id,
  email: row.email,
  fullName: row.full_name,
  role: row.role,
  assignedRoles: parseJson(row.assigned_roles_json, [row.role].filter(Boolean)),
  organizationId: row.organization_id,
  branchId: row.branch_id,
  permissions: parseJson(row.permissions_json, {}),
  isActive: row.is_active !== 0,
  offlineAccessEnabled: row.offline_access_enabled === 1,
  offlinePinEnrolled: Boolean(row.offline_pin_hash),
  offlinePasswordReady: Boolean(row.offline_password_hash) && row.offline_access_revoked !== 1 && isOfflinePasswordLoginEnabled(),
  offlinePasswordUpdatedAt: row.offline_password_updated_at || null,
  offlineAccessRevoked: row.offline_access_revoked === 1,
  offlinePinUpdatedAt: row.offline_pin_updated_at,
  offlineLockedUntil: row.offline_locked_until,
  organization: organizations[0] || null,
  branch: branches.find(
    (branch) => branch.id === row.branch_id
  ) || null,
  })
}

export const listOfflineAccessUsers = () => listUsers.all().map(publicUser)

export const setOfflineAccess = ({ targetUserId, enabled, actorUserId, ipAddress }) => {
  const user = selectUserById.get(targetUserId)
  if (!user) throw new Error('Staff member was not found in the local staff snapshot.')
  updateAccess.run(enabled ? 1 : 0, enabled ? 1 : 0, enabled ? 1 : 0, enabled ? 1 : 0, targetUserId)
  // Switching a person off also removes their offline password; switching back on lets it be set again the next
  // time they sign in online.
  setRevoked.run(enabled ? 0 : 1, targetUserId)
  if (!enabled) clearPassword.run(targetUserId)
  audit({
    eventType: enabled ? 'offline_access.enabled' : 'offline_access.revoked',
    actorUserId, targetUserId, success: true, ipAddress,
  })
  return publicUser(selectUserById.get(targetUserId))
}

export const resetOfflinePin = ({ targetUserId, actorUserId, ipAddress }) => {
  const user = selectUserById.get(targetUserId)
  if (!user) throw new Error('Staff member was not found in the local staff snapshot.')
  clearPin.run(targetUserId)
  clearPassword.run(targetUserId)
  audit({ eventType: 'offline_pin.reset', actorUserId, targetUserId, success: true, ipAddress })
  return publicUser(selectUserById.get(targetUserId))
}

export const enrollOfflinePin = ({ userId, pin, ipAddress }) => {
  const user = selectUserById.get(userId)
  if (!user || user.is_active === 0) throw offlineAuthError('Active staff profile is unavailable locally.', 403)
  if (user.offline_access_enabled !== 1) throw offlineAuthError('An administrator must enable offline PIN access first.', 403)
  if (!PIN_PATTERN.test(String(pin || ''))) throw offlineAuthError('Offline PIN must contain 6 to 12 digits.', 400)
  const salt = crypto.randomBytes(16).toString('base64')
  updatePin.run(salt, hashPin(pin, salt), nowIso(), userId)
  audit({ eventType: 'offline_pin.enrolled', actorUserId: userId, targetUserId: userId, success: true, ipAddress })
  return publicUser(selectUserById.get(userId))
}

/**
 * Remembers the password a person has just used to sign in online, so the same email and password work when the
 * internet is down. Only a salted, facility-bound scrypt verifier is kept. The caller has already proved who the
 * person is with their cloud session.
 */
export const syncOfflinePassword = ({ userId, password, ipAddress }) => {
  if (!isOfflinePasswordLoginEnabled()) {
    return { stored: false, reason: 'disabled' }
  }
  const user = selectUserById.get(userId)
  if (!user || user.is_active === 0) throw offlineAuthError('Active staff profile is unavailable locally.', 403)
  if (user.offline_access_revoked === 1) return { stored: false, reason: 'revoked' }
  const value = String(password || '')
  if (value.length < PASSWORD_MIN_LENGTH || value.length > PASSWORD_MAX_LENGTH) {
    throw offlineAuthError('Password length is not valid.', 400)
  }
  const salt = crypto.randomBytes(16).toString('base64')
  updatePassword.run(salt, hashPassword(value, salt), nowIso(), userId)
  audit({ eventType: 'offline_password.synced', actorUserId: userId, targetUserId: userId, success: true, ipAddress })
  return { stored: true, reason: '' }
}

export const authenticateOfflinePin = ({ email, pin, ipAddress }) => {
  const user = selectUserByEmail.get(String(email || '').trim())
  const now = Date.now()
  if (!user) {
    crypto.scryptSync(`unknown:${pin || ''}`, crypto.randomBytes(16), 32)
    audit({ eventType: 'offline_login.failed', success: false, detail: 'Unknown staff email.', ipAddress })
    throw offlineAuthError('Offline email or password is invalid.', 401)
  }

  const lockedUntil = user.offline_locked_until ? new Date(user.offline_locked_until).getTime() : 0
  if (lockedUntil > now) {
    audit({ eventType: 'offline_login.locked', targetUserId: user.id, success: false, ipAddress })
    throw offlineAuthError('Offline access is temporarily locked after repeated failed attempts.', 423)
  }
  const pinEligible = user.offline_access_enabled === 1 && Boolean(user.offline_pin_salt) && Boolean(user.offline_pin_hash)
  const passwordEligible = isOfflinePasswordLoginEnabled() && user.offline_access_revoked !== 1 &&
    Boolean(user.offline_password_salt) && Boolean(user.offline_password_hash)
  if (user.is_active === 0 || (!pinEligible && !passwordEligible)) {
    audit({ eventType: 'offline_login.failed', targetUserId: user.id, success: false, detail: 'Offline access unavailable.', ipAddress })
    throw offlineAuthError('Offline email or password is invalid.', 401)
  }

  // The box takes either the offline PIN or the normal password; both are checked against their own verifier.
  const credential = String(pin || '')
  const validPin = pinEligible && PIN_PATTERN.test(credential) &&
    safeEqual(hashPin(credential, user.offline_pin_salt), user.offline_pin_hash)
  const validPassword = passwordEligible && credential.length >= PASSWORD_MIN_LENGTH && credential.length <= PASSWORD_MAX_LENGTH &&
    safeEqual(hashPassword(credential, user.offline_password_salt), user.offline_password_hash)
  const valid = validPin || validPassword
  if (!valid) {
    const attempts = Number(user.offline_failed_attempts || 0) + 1
    const nextLock = attempts >= MAX_FAILED_ATTEMPTS
      ? new Date(now + LOCKOUT_MINUTES * 60 * 1000).toISOString()
      : null
    recordFailure.run(nextLock ? 0 : attempts, nextLock, user.id)
    audit({
      eventType: nextLock ? 'offline_login.locked' : 'offline_login.failed',
      targetUserId: user.id, success: false,
      detail: nextLock ? `Locked for ${LOCKOUT_MINUTES} minutes.` : `Failed attempt ${attempts}.`,
      ipAddress,
    })
    throw offlineAuthError(nextLock
      ? 'Offline access is temporarily locked after repeated failed attempts.'
      : 'Offline email or password is invalid.', nextLock ? 423 : 401)
  }

  clearFailures.run(user.id)
  audit({
    eventType: 'offline_login.succeeded', actorUserId: user.id, targetUserId: user.id, success: true,
    detail: validPassword ? 'Signed in with the password.' : 'Signed in with the offline PIN.', ipAddress,
  })
  return publicUser(selectUserById.get(user.id))
}

export const listOfflineAuthAudit = (limit = 100) =>
  listAudit.all(Math.min(Math.max(Number(limit) || 100, 1), 500))

export const auditOfflineLoginRateLimited = ({ email, ipAddress }) => {
  const user = selectUserByEmail.get(String(email || '').trim())
  audit({
    eventType: 'offline_login.rate_limited',
    targetUserId: user?.id || null,
    success: false,
    detail: 'Offline login request rejected by the dedicated rate limiter.',
    ipAddress,
  })
}

export const getOfflineAuthStatus = (userId) => {
  const user = selectUserById.get(userId)
  return user ? publicUser(user) : null
}
