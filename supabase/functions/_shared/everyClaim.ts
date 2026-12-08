import { fetchCappedRows } from './reportData.ts'

// The cloud returns at most 1,000 rows per request, and the Claims screen counts and totals what it is given,
// so claims are read page by page: all of them, or an error, never a silently shortened list.
export const EVERY_CLAIM_LIMIT = 50000

/** `createQuery` must return a fresh query that selects `id` and is ordered on `id` last. */
export const fetchEveryClaim = async (
  createQuery: Parameters<typeof fetchCappedRows>[0],
  limit: number = EVERY_CLAIM_LIMIT,
  pageSize?: number
) => {
  const { data, error, truncated } = await fetchCappedRows(createQuery, limit, pageSize)
  if (error) throw error
  if (truncated) throw new Error('There are too many claims to show at once.')

  // A claim saved while we page can push a row onto the next page; list it once.
  return [...new Map((data || []).map((claim) => [claim.id, claim])).values()]
}
