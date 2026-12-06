# Offline sign-in with the normal password: impact report (2026-12-06)

## What changed

Staff can sign in at the offline till with the same email and password they use online, so they no longer need a
separate offline PIN.

- **Web app (`src/context/AuthContext.jsx`).** After a successful online sign-in, and after a password change, the app
  hands the password to the pharmacy's branch server in the background (`syncBranchOfflinePassword`). It never delays
  or fails a sign-in: any error is swallowed.
- **Branch server.** New route `POST /api/auth/offline-password/sync` (the caller must present a valid cloud session,
  exactly as PIN enrolment does) stores a salted scrypt verifier of the password for that person. The offline login
  route accepts either the password or the offline PIN in the same box. New columns on the local `users` table:
  `offline_password_salt`, `offline_password_hash`, `offline_password_updated_at`, `offline_access_revoked`.
- **Administrator control.** A pharmacy-wide switch (`GET/PATCH /api/auth/offline-password-login`, shown in Settings >
  User Management) turns password sign-in off for the whole pharmacy; it is on by default. Turning a person's offline
  access off removes their offline password and keeps it off until an administrator turns it on again.
- **Screens.** The offline sign-in form says "Password" instead of "Offline PIN"; readiness and staff screens count a
  person with an offline password as ready.

## Security trade-off (please read)

The branch server now keeps a one-way verifier of each person's real cloud password, where before it kept only a
separate PIN verifier. If someone steals a pharmacy's branch computer, they can try to guess passwords offline against
those verifiers. Mitigations: scrypt with a high cost (N=32768) and a per-person random salt, bound to that server's
own id; the verifier is never the password; the same lockout as the PIN (5 wrong tries lock for 15 minutes) and the
offline-login rate limiter apply and every attempt is audited. Staff who reuse a password across services carry the
most risk. The pharmacy-wide switch lets an administrator go back to PIN-only.

## Who and what is affected

- Existing PIN users keep working unchanged. Anyone who signs in online after this ships (on a computer connected to
  the branch server) becomes able to sign in offline with their password.
- Creating staff accounts still needs the internet.
- A password changed or reset elsewhere (for example on a phone) reaches a pharmacy's server only when the person next
  signs in online on a computer connected to that server; until then the old password still works offline there.
- Signing out of the offline server and an administrator revoking access are unchanged.

## Release

The branch server and the web app inside the offline installer change, so a new offline installer is needed for
password sign-in to work at a pharmacy. The cloud site alone does not enable it.

## Tests

`local-branch-server/src/offlineAuthRepository.test.js` (storage as a verifier only, wrong password, lockout,
revocation, pharmacy-wide switch, disabled and unknown staff), `src/services/branchServerApi.test.js`,
`src/context/AuthContext.test.jsx` (the sync after a good sign-in only, and a failing sync never breaks sign-in).

## Rollback

Turn the pharmacy-wide switch off, or revert this change. The new columns are harmless if left in place.
