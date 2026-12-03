import { describe, expect, it } from 'vitest'
import { FAILURE_CATEGORIES, classifySyncFailure, isNetworkUnavailableError, nextRetryAt } from './syncFailure.js'

describe('sync failure classification', () => {
  it('pauses authentication failures and requires manual action for invalid writes', () => {
    expect(classifySyncFailure(new Error('JWT expired')).category).toBe(FAILURE_CATEGORIES.AUTH)
    expect(classifySyncFailure(new Error('Invalid sale payload')).category).toBe(FAILURE_CATEGORIES.VALIDATION)
    expect(classifySyncFailure(new Error('duplicate key value violates unique constraint')).category).toBe(FAILURE_CATEGORIES.CONFLICT)
  })

  it('treats a lost connection as an offline failure that never needs manual action', () => {
    for (const error of [
      { message: 'TypeError: fetch failed', details: 'Caused by: Error: getaddrinfo ENOTFOUND example.supabase.co (ENOTFOUND)', code: '' },
      new Error('Unable to reach Supabase from this branch server: fetch failed'),
      Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:31719'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }),
      Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }),
    ]) {
      expect(isNetworkUnavailableError(error)).toBe(true)
      expect(classifySyncFailure(error)).toMatchObject({ category: FAILURE_CATEGORIES.TRANSIENT, manual: false, offline: true })
    }
  })

  it('does not mistake an answer from the cloud for a lost connection', () => {
    for (const error of [
      new Error('Invalid sale payload'),
      { message: 'Service unavailable' },
      Object.assign(new Error('JWT expired, network request refused'), { status: 401 }),
      Object.assign(new Error('duplicate key; fetch failed earlier'), { code: '409' }),
    ]) {
      expect(isNetworkUnavailableError(error)).toBe(false)
      expect(classifySyncFailure(error).offline).toBeUndefined()
    }
    expect(classifySyncFailure(Object.assign(new Error('network error'), { status: 401 })).category).toBe(FAILURE_CATEGORIES.AUTH)
    expect(classifySyncFailure(Object.assign(new Error('fetch failed'), { code: '409' })).category).toBe(FAILURE_CATEGORIES.CONFLICT)
  })

  it('uses bounded retry intervals for transient failures', () => {
    expect(nextRetryAt(1, 0)).toBe('1970-01-01T00:00:30.000Z')
    expect(nextRetryAt(99, 0)).toBe('1970-01-01T00:30:00.000Z')
  })
})
