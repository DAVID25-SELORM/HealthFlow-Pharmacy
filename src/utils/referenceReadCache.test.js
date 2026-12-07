import { afterEach, expect, it, vi } from 'vitest'
const auth = vi.hoisted(() => ({ session: {} }))
vi.mock('../lib/supabase', () => ({ getCachedSupabaseSession: () => auth.session }))
import { createReferenceReadCache } from './referenceReadCache'
afterEach(() => vi.useRealTimers())
it('shares reads, expires, refreshes explicitly, and isolates sessions', async () => {
  vi.useFakeTimers()
  const cache = createReferenceReadCache(60000)
  const load = vi.fn().mockResolvedValue([])
  await Promise.all([cache.read('all', load), cache.read('all', load)])
  await cache.read('all', load)
  expect(load).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(60001)
  await cache.read('all', load)
  await cache.read('all', load, true)
  auth.session = {}
  await cache.read('all', load)
  expect(load).toHaveBeenCalledTimes(4)
})
it('does not retain failures or let a pre-mutation request refill the cleared cache', async () => {
  const cache = createReferenceReadCache()
  let finish
  const pending = cache.read('all', () => new Promise((resolve) => { finish = resolve }))
  await Promise.resolve()
  cache.clear()
  finish(['old'])
  await pending
  await expect(cache.read('all', async () => ['new'])).resolves.toEqual(['new'])
  cache.clear()
  await expect(cache.read('all', async () => { throw new Error('offline') })).rejects.toThrow('offline')
  await expect(cache.read('all', async () => ['recovered'])).resolves.toEqual(['recovered'])
})
