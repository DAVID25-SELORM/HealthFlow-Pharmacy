# Password reset link: keep the reset session impact report (2026-12-06)

## What changed

`src/context/AuthContext.jsx` now treats every session announcement as part of the password-reset flow while the page
is still on a reset link (`mode=recovery` in the address), not only `PASSWORD_RECOVERY` and the first `BOOTSTRAP`.
The extra events are `INITIAL_SESSION`, `SIGNED_IN`, `TOKEN_REFRESHED` and `USER_UPDATED`.

`src/pages/Login.jsx` no longer says "still being verified" once verification has finished without a session. It
says the link is no longer active and switches to the "send a fresh link" form.

## Why (found by reading the code; not reproduced with the real account)

Opening a reset link makes the auth library announce the new session as `SIGNED_IN` as well as `PASSWORD_RECOVERY`.
The `SIGNED_IN` was handled as an ordinary sign-in, which loads the staff profile and signs the person out when the
profile is switched off or cannot be confirmed. The reset form was then left with no session, no error and the
message "Your reset link is still being verified", so the password could never be saved. A newly added super admin
is the account most likely to hit this.

## Who and what is affected

- Only pages opened on a reset link (`mode=recovery`). Normal sign-in, sessions and offline sign-in are unchanged.
- On a reset link the person now stays on the new-password form until they save a password. No staff-profile checks
  run during that time; the password change is still made with the reset session, and the person is signed out
  straight afterwards and must sign in with the new password (unchanged).
- A switched-off account can now set a password, but it still cannot sign in: the normal sign-in checks the staff
  profile and refuses it.

## Tests

`src/context/AuthContext.test.jsx` adds a case for a `SIGNED_IN` on a reset link (it fails without this change).

## Rollback

Revert this change. No data or database change is involved.
