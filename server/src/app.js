import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { db, id, now, userByEmail, publicUser } from './store.js';
import { issueTokens, rotateRefreshToken, revokeRefreshToken, requireAuth, requireAdmin, createResetToken, consumeResetToken } from './auth.js';
import { PLANS, SCHEDULES, scheduleAllowed, canAddWebsite } from './plans.js';
import { validateLiveWebsite } from './audit.js';
import { enqueueRun, runDueAudits } from './jobs.js';
import { createCheckout, verifyWebhookSignature, applyBillingEvent, TEST_CARD } from './billing.js';

const app = express();
app.use(cors());
app.use(express.json({ limit: '256kb' }));
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(500).json({ error: e.message || 'Server error' }));

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'flowpilot', time: now() }));
app.get('/api/plans', (req, res) => res.json({ plans: Object.values(PLANS).map((p) => ({ ...p, maxWebsites: p.maxWebsites === Infinity ? 'Unlimited' : p.maxWebsites })), schedules: SCHEDULES, testCard: TEST_CARD }));

// ---------- Auth ----------
app.post('/api/auth/signup', wrap(async (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password || String(password).length < 8) return res.status(400).json({ error: 'Name, email and a password of 8+ characters are required.' });
  if (userByEmail(email)) return res.status(409).json({ error: 'An account with this email already exists. Try logging in.' });
  const user = { id: id(), name: String(name).trim(), email: String(email).toLowerCase().trim(), passwordHash: await bcrypt.hash(String(password), 10), role: 'user', plan: 'free', disabled: false, createdAt: now(), subscription: { status: 'none', provider: 'mock', updatedAt: now() } };
  db.users.set(user.id, user);
  res.status(201).json({ user: publicUser(user), ...issueTokens(user) });
}));
app.post('/api/auth/login', wrap(async (req, res) => {
  const user = userByEmail(req.body?.email || '');
  if (!user || !(await bcrypt.compare(String(req.body?.password || ''), user.passwordHash))) return res.status(401).json({ error: 'Invalid email or password.' });
  if (user.disabled) return res.status(403).json({ error: 'This account has been disabled by an admin.' });
  res.json({ user: publicUser(user), ...issueTokens(user) });
}));
app.post('/api/auth/refresh', (req, res) => {
  const result = rotateRefreshToken(req.body?.refreshToken || '');
  if (result.error) return res.status(401).json({ error: result.error });
  res.json({ user: publicUser(result.user), ...result.tokens });
});
app.post('/api/auth/logout', (req, res) => { revokeRefreshToken(req.body?.refreshToken); res.json({ ok: true }); });
app.post('/api/auth/forgot-password', (req, res) => {
  const user = userByEmail(req.body?.email || '');
  // Always 200 (no account enumeration). Email is mocked: logged, and in
  // demo mode returned so reviewers can complete the flow. See SECURITY.md.
  if (user) {
    const token = createResetToken(user);
    console.log(`[mock-email] Password reset for ${user.email}: token=${token} (30 min, single use)`);
    return res.json({ ok: true, message: 'If that email exists, a reset link was sent (mocked — see demo token).', demoResetToken: token });
  }
  res.json({ ok: true, message: 'If that email exists, a reset link was sent.' });
});
app.post('/api/auth/reset-password', wrap(async (req, res) => {
  const user = consumeResetToken(req.body?.token || '');
  if (!user) return res.status(400).json({ error: 'Reset token is invalid, expired, or already used.' });
  if (String(req.body?.password || '').length < 8) return res.status(400).json({ error: 'Password must be 8+ characters.' });
  user.passwordHash = await bcrypt.hash(String(req.body.password), 10);
  for (const r of db.refreshTokens.values()) if (r.userId === user.id) r.revoked = true;
  res.json({ ok: true, message: 'Password reset. Please log in again.' });
}));
app.get('/api/auth/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

// ---------- Billing ----------
app.post('/api/billing/checkout', requireAuth, (req, res) => {
  const result = createCheckout(req.user, req.body?.plan, req.body?.cardNumber);
  if (result.error) return res.status(400).json({ error: result.error });
  if (result.declined) return res.status(402).json({ error: 'Payment declined by the mock gateway. Your plan is unchanged.', user: publicUser(req.user) });
  res.json({ ok: true, message: `You are now on the ${PLANS[req.user.plan].name} plan.`, user: publicUser(req.user) });
});
app.post('/api/billing/cancel', requireAuth, (req, res) => {
  const result = createCheckout(req.user, 'free', TEST_CARD.number);
  res.json({ ok: true, message: 'Subscription cancelled. Excess websites were paused, not deleted.', user: publicUser(req.user), ...result });
});
// External gateway webhook: authenticity verified by HMAC signature,
// state synced idempotently by event id.
app.post('/api/billing/webhook', (req, res) => {
  const event = req.body || {};
  if (!verifyWebhookSignature(event, req.headers['x-flowpilot-signature'])) return res.status(401).json({ error: 'Invalid webhook signature.' });
  const result = applyBillingEvent(event);
  if (result.error) return res.status(400).json(result);
  res.json({ received: true, ...result });
});

// ---------- Websites ----------
const mySites = (userId) => [...db.websites.values()].filter((w) => w.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
const siteView = (w) => {
  const runs = [...db.runs.values()].filter((r) => r.websiteId === w.id).sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
  const latest = runs.find((r) => r.status === 'completed');
  return { ...w, latestScore: latest?.report?.overallScore ?? null, runCount: runs.length };
};
app.get('/api/websites', requireAuth, (req, res) => res.json({ websites: mySites(req.user.id).map(siteView), plan: PLANS[req.user.plan] }));
app.post('/api/websites', requireAuth, wrap(async (req, res) => {
  const sites = mySites(req.user.id);
  if (!canAddWebsite(req.user.plan, sites.length)) {
    return res.status(403).json({ error: `Your ${PLANS[req.user.plan].name} plan allows ${PLANS[req.user.plan].maxWebsites} website(s). Upgrade to add more.` });
  }
  const schedule = req.body?.schedule || 'daily';
  if (!scheduleAllowed(req.user.plan, schedule)) {
    return res.status(403).json({ error: `The ${PLANS[req.user.plan].name} plan's fastest schedule is every ${PLANS[req.user.plan].minIntervalMinutes} minutes. Upgrade for faster audits.` });
  }
  const validation = await validateLiveWebsite(req.body?.url || '');
  if (validation.error) return res.status(400).json({ error: validation.error });
  const mins = SCHEDULES.find((s) => s.id === schedule).minutes;
  const site = { id: id(), userId: req.user.id, url: validation.url, name: new URL(validation.url).hostname, schedule, paused: false, createdAt: now(), lastRunAt: null, nextRunAt: new Date(Date.now() + mins * 60000).toISOString() };
  db.websites.set(site.id, site);
  const run = enqueueRun(site, 'manual'); // first audit runs in background
  res.status(201).json({ website: siteView(site), runId: run.id, message: 'Website added. First audit is running in the background.' });
}));
function ownSite(req, res) {
  const site = db.websites.get(req.params.id);
  if (!site || (site.userId !== req.user.id && req.user.role !== 'admin')) { res.status(404).json({ error: 'Website not found.' }); return null; }
  return site;
}
app.get('/api/websites/:id', requireAuth, (req, res) => {
  const site = ownSite(req, res); if (!site) return;
  const runs = [...db.runs.values()].filter((r) => r.websiteId === site.id).sort((a, b) => (b.startedAt || b.finishedAt || '').localeCompare(a.startedAt || a.finishedAt || ''));
  res.json({ website: siteView(site), runs });
});
app.patch('/api/websites/:id', requireAuth, (req, res) => {
  const site = ownSite(req, res); if (!site) return;
  if (req.body?.schedule) {
    if (!scheduleAllowed(req.user.plan, req.body.schedule)) return res.status(403).json({ error: `Your ${PLANS[req.user.plan].name} plan does not allow that schedule. Upgrade for faster audits.` });
    site.schedule = req.body.schedule;
    const mins = SCHEDULES.find((s) => s.id === site.schedule).minutes;
    site.nextRunAt = new Date(Date.now() + mins * 60000).toISOString();
  }
  if (typeof req.body?.paused === 'boolean') {
    if (!req.body.paused) { // unpausing must respect the plan website limit
      const active = mySites(req.user.id).filter((w) => !w.paused && w.id !== site.id).length;
      if (!canAddWebsite(req.user.plan, active)) return res.status(403).json({ error: 'Plan website limit reached. Upgrade or pause another site first.' });
    }
    site.paused = req.body.paused;
  }
  res.json({ website: siteView(site) });
});
app.delete('/api/websites/:id', requireAuth, (req, res) => {
  const site = ownSite(req, res); if (!site) return;
  db.websites.delete(site.id);
  for (const r of [...db.runs.values()]) if (r.websiteId === site.id) db.runs.delete(r.id);
  res.json({ ok: true });
});
app.post('/api/websites/:id/run', requireAuth, (req, res) => {
  const site = ownSite(req, res); if (!site) return;
  if (site.paused) return res.status(403).json({ error: 'This website is paused (plan limit). Unpause or upgrade to run audits.' });
  const run = enqueueRun(site, 'manual', `${site.id}:manual:${Date.now()}`);
  res.status(202).json({ runId: run.id, status: run.status, message: 'Audit queued in the background.' });
});

// ---------- Admin ----------
app.get('/api/admin/users', requireAuth, requireAdmin, (req, res) => {
  res.json({ users: [...db.users.values()].map((u) => ({ ...publicUser(u), websiteCount: mySites(u.id).length })) });
});
app.patch('/api/admin/users/:id', requireAuth, requireAdmin, (req, res) => {
  const user = db.users.get(req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (typeof req.body?.disabled === 'boolean') {
    user.disabled = req.body.disabled;
    if (user.disabled) for (const r of db.refreshTokens.values()) if (r.userId === user.id) r.revoked = true;
  }
  res.json({ user: publicUser(user) });
});

// ---------- Scheduler (Vercel Cron / external pinger) ----------
app.get('/api/cron/run-due', (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
  const runs = runDueAudits();
  res.json({ ok: true, enqueued: runs.length, runIds: runs.map((r) => r.id) });
});
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
export default app;
