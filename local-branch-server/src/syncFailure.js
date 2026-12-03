export const FAILURE_CATEGORIES = Object.freeze({
  TRANSIENT: 'TRANSIENT',
  AUTH: 'AUTH',
  VALIDATION: 'VALIDATION',
  CONFLICT: 'CONFLICT',
  PERMANENT: 'PERMANENT',
  MANUAL_INTERVENTION: 'MANUAL_INTERVENTION',
})

const RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000, 900_000, 1_800_000]
export const MAX_TRANSIENT_ATTEMPTS = 6

// Losing the internet says nothing about the record being sent, so it must never use up that record's attempts.
// Otherwise a pharmacy that is offline for more than about an hour would find every queued sale and claim marked
// "manual intervention" instead of sending on reconnect.
const NETWORK_UNAVAILABLE_PATTERN =
  /fetch failed|unable to reach supabase|enotfound|eai_again|econnrefused|econnreset|etimedout|enetunreach|enetdown|ehostunreach|socket hang up|network ?error|networkerror|aborterror|operation was aborted|und_err_connect_timeout/

// An answer from the server (a status such as 401 or 409) is not a lost connection, whatever the words in it say.
const ANSWER_STATUS_CODES = new Set(['400', '401', '403', '409', '422'])

export const isNetworkUnavailableError = (error) => {
  if (!error) return false
  if (ANSWER_STATUS_CODES.has(String(error?.status || error?.code || '').toUpperCase())) return false
  const text = [
    error?.message || (typeof error === 'string' ? error : ''),
    error?.details,
    error?.name,
    error?.code,
    error?.cause?.code,
    error?.cause?.message,
  ].filter(Boolean).join(' ').toLowerCase()
  return NETWORK_UNAVAILABLE_PATTERN.test(text)
}

// The same words as SQL LIKE patterns, for records whose error text was saved before this existed.
export const NETWORK_UNAVAILABLE_SQL_PATTERNS = Object.freeze([
  '%fetch failed%',
  '%Unable to reach Supabase%',
  '%ENOTFOUND%',
  '%EAI_AGAIN%',
  '%ECONNREFUSED%',
  '%ECONNRESET%',
  '%ETIMEDOUT%',
  '%ENETUNREACH%',
])

export const classifySyncFailure = (error) => {
  const message = String(error?.message || error || 'Sync failed.').toLowerCase()
  const code = String(error?.code || error?.status || '').toUpperCase()
  if (isNetworkUnavailableError(error)) {
    return { category: FAILURE_CATEGORIES.TRANSIENT, code: 'NETWORK_UNAVAILABLE', manual: false, offline: true }
  }
  if (code === '401' || code === '403' || /unauthori[sz]ed|forbidden|token|jwt|session|authentication/.test(message)) {
    return { category: FAILURE_CATEGORIES.AUTH, code: code || 'AUTH_REQUIRED', manual: false }
  }
  if (code === '409' || /conflict|duplicate key|already exists|unique constraint/.test(message)) {
    return { category: FAILURE_CATEGORIES.CONFLICT, code: code || 'CONFLICT', manual: true }
  }
  if (code === '400' || code === '422' || /invalid |missing |must |cannot |not found|violat/.test(message)) {
    return { category: FAILURE_CATEGORIES.VALIDATION, code: code || 'VALIDATION', manual: true }
  }
  if (/unsupported sync event|not implemented|permission denied|does not exist/.test(message)) {
    return { category: FAILURE_CATEGORIES.PERMANENT, code: code || 'PERMANENT', manual: true }
  }
  return { category: FAILURE_CATEGORIES.TRANSIENT, code: code || 'TRANSIENT', manual: false }
}

export const nextRetryAt = (attemptCount, now = Date.now()) => {
  const delay = RETRY_DELAYS_MS[Math.min(Math.max(Number(attemptCount || 1) - 1, 0), RETRY_DELAYS_MS.length - 1)]
  return new Date(now + delay).toISOString()
}
