// Old sales carry no branch. They count under their seller's branch, as in Accounting.
// Returns a PostgREST "or" filter, or '' when the branch has no known staff.
export const branchSalesFilter = (branchId, sellerIds = []) =>
  sellerIds.length > 0
    ? `branch_id.eq.${branchId},and(branch_id.is.null,sold_by.in.(${sellerIds.join(',')}))`
    : ''
