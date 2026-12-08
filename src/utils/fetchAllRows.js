// One request returns at most about 1,000 rows, so anything being totalled is read in pages.
export const PAGE_SIZE = 1000
const MAX_PAGES = 200

// buildQuery must return a fresh query each time, ordered so that no two rows can swap places.
export const fetchAllRows = async (buildQuery) => {
  const rows = []
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data, error } = await buildQuery().range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < PAGE_SIZE) return rows
  }
  throw new Error('There are too many records to total here. Choose a shorter period.')
}
