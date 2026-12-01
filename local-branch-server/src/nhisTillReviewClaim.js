// The claim an NHIA sale at the till leaves for the claims officer. Shared by the app and the offline server.
//
// The medicines have left the counter, but this record is not yet a recorded supply: only the cloud's coverage check
// may record one (nhisOnlineServing.js), and the till does not collect dose, frequency or duration. So the claim is
// saved as an unserved draft, which is the one state that may still lack them. A claims officer completes it and
// serves it online. The dispensing date stays the day of the sale, so serving later records the right day.
export const TILL_REVIEW_CLAIM_STATE = Object.freeze({
  allowIncompleteReview: true,
  status: 'draft',
  servingStatus: 'pending',
})

export const toTillReviewSupplyState = (quantity, saleDay) => ({
  dispensaryDate: saleDay,
  prescribedQty: quantity,
  dispensedQty: 0,
  servedQty: 0,
  servingStatus: 'pending',
  servedAt: null,
})

// Staff who sell but do not manage claims may leave a new draft behind, and nothing else. The server chooses the
// record's identity, so this request can never replace a claim that already exists. Returns null for anything else.
// The unserved, CC code and duplicate rules still run when the record is saved.
export const toTillStaffNewClaim = (body, userId) => {
  if (!body || body.status !== TILL_REVIEW_CLAIM_STATE.status) return null
  const claim = { ...body, created_by: userId || null }
  for (const field of ['id', 'local_id', 'claim_number', 'organization_id', 'branch_id', 'created_at', 'submission_month']) {
    delete claim[field]
  }
  return claim
}
