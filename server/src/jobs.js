import { db, id, now } from './store.js';
import { auditWebsite } from './audit.js';
import { aiSuggestions } from './ai.js';
import { PLANS } from './plans.js';

// Background audit jobs. Runs are created as records first (queued), then
// processed OUTSIDE the request handler. Idempotency: every run carries a
// unique runKey; enqueueing the same key twice returns the existing run,
// and a run already running/completed is never re-executed — so a crash
// + retry cannot create duplicate results. Transient failures retry with
// exponential backoff (max 3 attempts). Business priority = queue order.
const queue = [];
let processing = false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function enqueueRun(website, trigger, runKey) {
  const key = runKey || `${website.id}:${trigger}:${new Date().toISOString().slice(0, 16)}`;
  const existing = [...db.runs.values()].find((r) => r.runKey === key);
  if (existing) return existing;
  const run = { id: id(), websiteId: website.id, userId: website.userId, status: 'queued', trigger, runKey: key, attempts: 0, startedAt: null, finishedAt: null, error: null, report: null, suggestions: null, aiSource: null };
  db.runs.set(run.id, run);
  const owner = db.users.get(website.userId);
  run.priority = PLANS[owner?.plan]?.priority || 0;
  queue.push(run.id);
  queue.sort((a, b) => (db.runs.get(b).priority || 0) - (db.runs.get(a).priority || 0));
  setImmediate(processQueue); // background: not inside the request handler
  return run;
}
async function processQueue() {
  if (processing) return;
  processing = true;
  while (queue.length) {
    const run = db.runs.get(queue.shift());
    if (!run || run.status === 'completed' || run.status === 'running') continue; // idempotent
    await executeRun(run);
  }
  processing = false;
}
async function executeRun(run) {
  const website = db.websites.get(run.websiteId);
  const owner = db.users.get(run.userId);
  if (!website) { run.status = 'failed'; run.error = 'Website was deleted.'; run.finishedAt = now(); return; }
  run.status = 'running'; run.startedAt = now();
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    run.attempts = attempt;
    try {
      const report = await auditWebsite(website.url);
      run.report = report;
      if (PLANS[owner?.plan]?.aiSuggestions) {
        const { suggestions, source } = await aiSuggestions(report);
        run.suggestions = suggestions; run.aiSource = source;
      } else {
        run.suggestions = null; run.aiSource = null; // Free plan: report only
      }
      run.status = 'completed'; run.error = null; run.finishedAt = now();
      website.lastRunAt = run.finishedAt;
      const mins = { '15min': 15, hourly: 60, daily: 1440, weekly: 10080 }[website.schedule] || 1440;
      website.nextRunAt = new Date(Date.now() + mins * 60000).toISOString();
      return;
    } catch (e) {
      lastError = e;
      if (attempt < 3) await sleep(500 * 2 ** attempt); // backoff: 1s, 2s
    }
  }
  run.status = 'failed'; run.error = lastError?.message || 'Audit failed.'; run.finishedAt = now();
}
// Scheduler tick: enqueue every due, unpaused website. Called by
// node-cron in a long-running server and by Vercel Cron in production.
export function runDueAudits() {
  const due = [...db.websites.values()].filter((w) => !w.paused && w.nextRunAt && new Date(w.nextRunAt) <= new Date());
  return due.map((w) => enqueueRun(w, 'schedule', `${w.id}:schedule:${w.nextRunAt}`));
}
// Serverless support: Vercel freezes the function after the response, so
// api/index.js passes this promise to waitUntil() to let the queue drain.
export async function whenQueueIdle(timeoutMs = 55000) {
  const start = Date.now();
  while ((queue.length || processing) && Date.now() - start < timeoutMs) await sleep(250);
}
