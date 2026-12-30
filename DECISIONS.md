# DECISIONS.md — FlowPilot

## What was built vs skipped

**Built:** email/password auth with bcrypt + JWT access/refresh rotation and
revocation, forgot-password (single-use token, mocked email), user/admin
roles with admin user list + disable, Free/Pro/Business plans with
server-enforced limits, mock billing with signed idempotent webhooks,
real-website validation, SSRF-safe crawler (homepage + 5 pages, robots.txt
respect, timeouts, clear User-Agent), structured JSON report with category
scores + overall 0–100, background job queue with idempotent run keys and
retry/backoff, AI suggestions from the report, responsive dashboard with
loading/empty/error states and optimistic add, CI (lint + tests + build),
live Vercel deployment.

**Skipped / mocked (with reasons):**
- **Real payment gateway → mock provider.** No gateway account was available
  without signup/KYC. The mock mirrors the real shape: checkout → async
  signed webhook → idempotent state sync. Swapping in Stripe/Razorpay test
  mode replaces `createCheckout`/`verifyWebhookSignature` in
  `server/src/billing.js`; `applyBillingEvent` and all plan logic stay.
  Accepted by the brief at slightly fewer points.
- **Email → mocked.** Reset tokens are logged and returned in demo mode so
  reviewers can complete the flow. Production would send via
  Mailtrap/SES from the same `createResetToken` call site.
- **AI → rule engine by default, real LLM when a key is set.** The brief
  forbids requiring a paid key. With `OPENAI_API_KEY` (any
  OpenAI-compatible endpoint incl. OpenRouter/Groq) a real model writes the
  suggestions from the report JSON; without it, a grounded rule engine maps
  each finding to a fix. Both cite the finding (`basedOn`); neither sees raw
  HTML. AI failure falls back to rules and never fails the run.
- **PageSpeed Insights → skipped.** Optional in the brief; response time and
  page size are measured directly instead of mocking Core Web Vitals numbers.
- **Database → Mongoose models + seeded in-memory demo store.** Vercel's
  filesystem is ephemeral and reviewers must click through with zero setup,
  so the deployed demo runs the identical service code against a seeded
  in-memory store (`server/src/store.js`). `server/src/models.js` defines
  the Atlas schemas and `MONGODB_URI` enables the connection; the store
  module is the single seam to swap. Trade-off: demo data resets on cold
  start. This is the biggest known gap (see SECURITY.md).
- **Next.js → React + Vite SPA.** The dashboard is behind auth; SSR buys
  nothing here and Vite keeps the Vercel deploy to one function + static
  assets. Recorded as a deliberate stack change.

## The 3 hardest trade-offs

1. **Serverless hosting vs background jobs.** Audits must not run in a
   request handler, but Vercel has no long-running worker. Solution: runs
   are persisted records processed by an in-process queue (`setImmediate`)
   in the warm instance, `node-cron` ticks every minute when self-hosted,
   and Vercel Cron hits `/api/cron/run-due`. The queue interface is the seam
   for BullMQ + Redis at scale.
2. **Crawling arbitrary user URLs vs SSRF.** A user-supplied URL crawler is
   an SSRF primitive. Every URL is scheme-checked, localhost/private/
   link-local/metadata ranges are rejected, and DNS answers are validated
   (any private answer rejects the host — DNS-rebinding defence). Redirects
   are followed by fetch; a redirect to a private IP is a residual risk
   noted in SECURITY.md.
3. **Zero-setup demo vs real persistence.** Reviewers need a working test
   account instantly; Atlas + seeded users would need credentials shared
   out-of-band. The in-memory store keeps the demo honest (real auth, real
   crawling, real plan enforcement) at the cost of durability.

## How the hard parts work

- **Idempotency:** every audit run has a unique `runKey`
  (`website:trigger:window`). Enqueueing the same key returns the existing
  run; completed/running runs are never re-executed, so crash + retry
  cannot duplicate results. Billing events are likewise applied at most
  once by event id, so webhook retries are safe.
- **Token rotation:** access JWT 15 min; refresh token 7 days, stored only
  as a SHA-256 hash (revocable). Each refresh revokes the presented token
  and issues a new one in the same family. Replaying a rotated token
  revokes the whole family (theft detection) and forces re-login. Logout
  and admin-disable revoke refresh tokens; password reset revokes all.
- **Webhook sync:** checkout never trusts the browser. The gateway (mock)
  emits `payment.succeeded` / `plan_changed` / `cancelled` /
  `payment.failed` events signed with HMAC-SHA256; `POST
  /api/billing/webhook` verifies the signature with a timing-safe compare
  before applying state. Declined test card → `payment.failed` → plan
  unchanged, subscription `past_due`.
- **Plan enforcement:** `server/src/plans.js` is the single source of
  truth, checked in the API on website create, schedule change, unpause,
  and audit run. A Free user calling the API directly still cannot set an
  hourly schedule or add a second site. Downgrade: oldest sites stay
  active up to the new limit, the rest pause; fast schedules slow to the
  plan minimum. Nothing is deleted.
- **Scoring:** each category (SEO 35%, performance 30%, accessibility 20%,
  best-practices 15%) starts at 100; issues deduct high 18 / medium 10 /
  low 5; non-HTTPS deducts a further 25 from best-practices. Simple,
  explainable, and unit-tested.
- **Retries:** audit execution retries transient failures up to 3 attempts
  with exponential backoff (1s, 2s). A down/blocking site ends as a
  `failed` run with a human-readable reason — the job never crashes.

## Scaling to 10k users — first bottleneck

The in-process queue + in-memory store is the first wall (single instance,
no durability). Path: (1) MongoDB Atlas as the store behind the existing
seam; (2) BullMQ + Redis workers with per-plan priority queues and
per-host crawl rate limits; (3) stateless API instances behind a load
balancer (JWT auth already stateless; refresh-token hashes move to Redis/
Mongo); (4) cache audit reports and paginate run history. The crawler
itself is I/O-bound and parallelises cleanly across workers; the next
bottleneck after that is politeness/rate-limiting toward target sites.
