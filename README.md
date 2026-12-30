# ✈ FlowPilot — Website audits on autopilot

FlowPilot is a small but real subscription SaaS (MERN): users sign up, pick a
plan, add a real live website, and a **background job** audits it on a
schedule (HTTPS, status, speed, title/meta, headings, alt text, internal
links, robots.txt, sitemap.xml, structured data — homepage + up to 5 internal
pages). An AI layer reads the **audit report** and returns concrete
improvement suggestions. The dashboard shows scores, issues, suggestions and
full run history.

Built as the EdgeLink Technology MERN technical assessment.

## Live demo

- **Live URL:** https://flowpilot-audit.vercel.app
- **Test account (Pro plan):** `demo@flowpilot.demo` / `Demo123!`
- **Admin account:** `admin@flowpilot.demo` / `Admin123!`
- **Test payment:** card `4242 4242 4242 4242`, any future expiry, any CVC.
  Card `4000 0000 0000 0002` simulates a declined payment.
  Billing is a mock gateway behind a clean interface (see DECISIONS.md);
  subscription state syncs through HMAC-signed, idempotent webhook events,
  exactly like Stripe/Razorpay test mode.

Try the full flow: log in → Billing → upgrade/downgrade → add a real website
(e.g. `https://example.org`) → watch the background audit complete → open the
report for scores, issues and AI suggestions.

## Run locally (under 10 minutes)

```bash
git clone https://github.com/SharangPm/flowpilot.git
cd flowpilot
npm run install:all
npm run dev        # API on :5000, React client on :5173 (proxies /api)
```

No keys or database needed: without `MONGODB_URI` the app runs on a seeded
in-memory demo store. Optional env vars are documented in `.env.example`
(MongoDB Atlas, OpenAI-compatible AI key, webhook/cron secrets).

```bash
npm test           # 9 unit tests (plans, SSRF, scoring, webhooks, token rotation…)
npm run lint
npm run build      # production client build
```

## Architecture

```
client/   React + Vite SPA (auth, dashboard, billing, report, admin)
server/   Node + Express, layered routes -> services -> data
  src/app.js      REST routes
  src/auth.js     bcrypt, JWT access + rotating refresh tokens, reset tokens
  src/billing.js  mock gateway, signed webhooks, plan application/downgrade
  src/audit.js    crawler (fetch + Cheerio), checks, scoring, robots respect
  src/ai.js       AI suggestions from the report (LLM or grounded rule engine)
  src/jobs.js     background queue: idempotent run keys, retry + backoff,
                  Business priority, scheduler tick
  src/ssrf.js     SSRF guard (private IPs, metadata endpoints, DNS rebinding)
  src/plans.js    single source of truth for plan limits (server-enforced)
  src/models.js   Mongoose schemas for the MongoDB Atlas path
api/      Vercel serverless entry (whole Express app as one function)
```

Scheduling: `node-cron` ticks every minute in a long-running server; on
Vercel, Cron hits `GET /api/cron/run-due` (Bearer `CRON_SECRET`). Audits
never run inside a request handler — creating a website or clicking
“Run audit now” only enqueues a run.

## Plans (enforced on the server)

| Plan | Websites | Fastest schedule | AI suggestions |
|---|---|---|---|
| Free | 1 | Daily | No (report only) |
| Pro | 10 | Hourly | Yes |
| Business | Unlimited | Every 15 min | Yes + queue priority |

Downgrading pauses excess websites (oldest stay active) and slows schedules
to the new plan minimum. Nothing is deleted.

## Docs

- [DECISIONS.md](DECISIONS.md) — trade-offs, mocks, idempotency, token
  rotation, webhook sync, scaling notes.
- [SECURITY.md](SECURITY.md) — measures taken and known gaps.
