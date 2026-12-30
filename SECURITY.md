# SECURITY.md — FlowPilot

## Measures taken

- **Passwords:** bcrypt-hashed (cost 10), never stored or logged in plain
  text. Minimum 8 characters.
- **Sessions:** short-lived JWT access tokens (15 min); refresh tokens are
  stored only as SHA-256 hashes, rotated on every use, revocable on
  logout / password reset / admin disable. Reuse of a rotated refresh
  token revokes the entire token family.
- **Password reset:** single-use, 30-minute tokens, stored hashed; the
  forgot-password endpoint always returns 200 (no account enumeration).
- **Authorization:** every website/run query is scoped to the owner
  (admins excepted); plan limits and schedules are enforced server-side,
  not just hidden in the UI.
- **SSRF protection:** audit URLs must be http(s); localhost, `.local`/
  `.internal`, private, link-local and cloud-metadata (169.254.169.254)
  addresses are rejected; DNS is resolved and any private answer rejects
  the host (rebinding defence). Crawl is capped at 6 pages, 8s timeouts,
  2MB HTML, clear `FlowPilotBot` User-Agent, robots.txt honoured.
- **Billing webhooks:** HMAC-SHA256 signature verified with a timing-safe
  comparison before any state change; events applied idempotently by id.
  The browser's payment claim is never trusted.
- **Secrets:** no keys in the repo; `.env.example` documents every
  variable. Demo/test credentials are clearly labelled test-only.
- **Input handling:** JSON body capped at 256kb; URLs parsed with the URL
  API; React escapes rendered report content by default.
- **Scheduler endpoint:** `/api/cron/run-due` requires a Bearer
  `CRON_SECRET` when configured.

## Known gaps (honest list)

- **Demo persistence:** the deployed demo uses a seeded in-memory store;
  data resets on cold start and refresh-token revocation does not survive
  restarts. Production needs the MongoDB Atlas store wired behind
  `store.js` (models already defined).
- **Redirect SSRF:** `fetch` follows redirects; a public URL redirecting
  to a private IP is not re-validated hop-by-hop. Fix: manual redirect
  handling with `assertPublicHost` per hop.
- **Mock email:** reset tokens are returned in the API response in demo
  mode so reviewers can finish the flow. This must be removed when real
  email (Mailtrap/SES) is wired.
- **No rate limiting** on auth or audit-trigger endpoints yet; add
  per-IP/per-user limits (e.g. express-rate-limit + Redis) before public
  launch. Login has no lockout/backoff.
- **Tokens in localStorage** (SPA convenience) are XSS-exposed; production
  should use httpOnly, Secure, SameSite cookies for the refresh token.
- **Default dev secrets** exist for zero-setup local runs; production must
  set `JWT_SECRET`, `REFRESH_SECRET`, `BILLING_WEBHOOK_SECRET`,
  `CRON_SECRET` via environment.
- **No email verification, 2FA, or audit log** of admin actions.
