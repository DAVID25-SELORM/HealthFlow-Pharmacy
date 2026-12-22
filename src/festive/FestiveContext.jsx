import { useCallback, useEffect, useMemo, useState } from 'react'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { resolveActiveCelebration } from './engine'
import { FestiveContext } from './festiveStore'
import { FESTIVE_UPDATED_EVENT } from '../services/festiveService'

const CACHE_KEY = 'healthflow.festive.v1'
const DISMISSED_KEY = 'healthflow.festive.dismissed'
const CACHE_MS = 60 * 60 * 1000 // ask the database at most once an hour
const RECHECK_MS = 10 * 60 * 1000 // re-evaluate the dates every 10 minutes (no network)

const readJson = (storage, key, fallback) => {
  try {
    const raw = storage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}
const writeJson = (storage, key, value) => {
  try {
    storage.setItem(key, JSON.stringify(value))
  } catch {
    // Not remembering is fine.
  }
}

let inFlight = null
const loadCalendar = async () => {
  const cached = readJson(window.localStorage, CACHE_KEY, null)
  if (cached && Date.now() - cached.savedAt < CACHE_MS) return cached
  if (!isSupabaseConfigured() || !supabase) return cached || { celebrations: [], settings: {} }
  if (!inFlight) {
    inFlight = Promise.all([
      supabase.from('festive_celebrations').select('*'),
      supabase.from('festive_settings').select('*').eq('id', 1).maybeSingle(),
    ])
      .then(([celebrations, settings]) => {
        if (celebrations.error) throw celebrations.error
        const fresh = { celebrations: celebrations.data || [], settings: settings.data || {}, savedAt: Date.now() }
        writeJson(window.localStorage, CACHE_KEY, fresh)
        return fresh
      })
      .catch(() => cached || { celebrations: [], settings: {}, savedAt: Date.now() - CACHE_MS + 5 * 60 * 1000 })
      .finally(() => {
        inFlight = null
      })
  }
  return inFlight
}

export const FestiveProvider = ({ children }) => {
  const [calendar, setCalendar] = useState(() => readJson(window.localStorage, CACHE_KEY, null))
  const [now, setNow] = useState(() => new Date())
  const [dismissedKeys, setDismissedKeys] = useState(() => [
    ...readJson(window.localStorage, DISMISSED_KEY, []),
    ...readJson(window.sessionStorage, DISMISSED_KEY, []),
  ])

  useEffect(() => {
    let cancelled = false
    loadCalendar().then((loaded) => {
      if (!cancelled && loaded) setCalendar(loaded)
    })
    const reload = () => loadCalendar().then((loaded) => !cancelled && loaded && setCalendar(loaded))
    window.addEventListener(FESTIVE_UPDATED_EVENT, reload)
    const tick = () => setNow(new Date())
    const timer = window.setInterval(tick, RECHECK_MS)
    const onVisible = () => document.visibilityState === 'visible' && tick()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(FESTIVE_UPDATED_EVENT, reload)
    }
  }, [])

  const active = useMemo(
    () => (calendar ? resolveActiveCelebration(calendar.celebrations, calendar.settings, now) : null),
    [calendar, now]
  )

  // The theme name on the page lets the stylesheet add the decorations; removing it restores plain HealthFlow.
  useEffect(() => {
    const root = document.documentElement
    if (active) root.setAttribute('data-festive', active.theme || 'generic')
    else root.removeAttribute('data-festive')
    return () => root.removeAttribute('data-festive')
  }, [active])

  const dismiss = useCallback(() => {
    if (!active) return
    const storage = active.display_mode === 'every_visit' ? window.sessionStorage : window.localStorage
    const stored = readJson(storage, DISMISSED_KEY, [])
    const next = [...stored.filter((key) => key !== active.occurrenceKey), active.occurrenceKey].slice(-30)
    writeJson(storage, DISMISSED_KEY, next)
    setDismissedKeys((current) => [...current, active.occurrenceKey])
  }, [active])

  const value = useMemo(
    () => ({ active, bannerDismissed: Boolean(active && dismissedKeys.includes(active.occurrenceKey)), dismiss }),
    [active, dismissedKeys, dismiss]
  )

  return <FestiveContext.Provider value={value}>{children}</FestiveContext.Provider>
}
