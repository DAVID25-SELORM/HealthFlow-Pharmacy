import { getCachedSupabaseSession } from '../lib/supabase'

export const createReferenceReadCache = (ttlMs = 60000) => {
  let sessions = new WeakMap()
  return {
    clear() { sessions = new WeakMap() },
    async read(key, load, force = false) {
      const session = getCachedSupabaseSession()
      if (!session) return load()
      let entries = sessions.get(session)
      if (!entries) { entries = new Map(); sessions.set(session, entries) }
      const existing = entries.get(key)
      if (!force && existing && (existing.pending || Date.now() < existing.expiresAt)) return existing.promise
      const entry = { pending: true, expiresAt: 0, promise: null }
      entry.promise = Promise.resolve().then(load).then((rows) => {
        entry.pending = false
        entry.expiresAt = Date.now() + ttlMs
        return rows
      }).catch((error) => {
        if (entries.get(key) === entry) entries.delete(key)
        throw error
      })
      entries.set(key, entry)
      return entry.promise
    },
  }
}
