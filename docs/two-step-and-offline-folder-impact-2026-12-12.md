# Impact: two-step sign-in and offline folder lock (2026-12-12)

## Two-step sign-in (AUTH-006)

- New optional two-step sign-in using an authenticator app (Supabase multi-factor, no new database tables).
- Settings, Security card: turn on (scan picture, enter code) or turn off.
- A person who has turned it on sees a code screen after their password in every new sign-in. The workspace is not shown until a valid code is entered.
- Administrators see a recommendation to turn it on. It is not forced, so nobody is locked out on release.
- A check that cannot be completed, and offline branch sessions, are let through.
- Limit to know about: the code screen is enforced by the app. Someone with a stolen password who calls the cloud database directly (not through the app) is not stopped by it. Enforcing the code in the database for administrators is a possible later step.
- Needs the Supabase project's authenticator-app (TOTP) multi-factor option to be switched on (Authentication settings). Rollback: remove `TwoStepGate` from `App.jsx`.

## Offline folder lock (OFFLINE-SEC-001)

- `install-service.ps1` limits `C:\HealthFlowLocal` to administrators and the HealthFlow service (SYSTEM), before files are copied and again afterwards so existing files take the same rule. Runs on every install and update.
- Takes effect on a server once it is installed or updated with a new offline release. This change does not itself publish one.
- Rollback: `icacls C:\HealthFlowLocal /grant:r *S-1-5-32-545:(OI)(CI)RX` (not recommended).

## Release

No database change and no function deploy. Merge publishes the website. The offline part needs a new offline release (the owner's step).
