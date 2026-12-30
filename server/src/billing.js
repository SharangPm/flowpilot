import crypto from 'node:crypto';
import { db, now } from './store.js';
import { PLANS } from './plans.js';

// Mock billing provider behind a clean interface. It mirrors a real
// gateway's shape (Stripe/Razorpay test mode): checkout creates a
// session, payment completes asynchronously, and subscription state is
// synced ONLY through signed webhook events — never by trusting the
// browser's "I paid" claim. Swapping in Stripe test mode means replacing
// createCheckout + verifyWebhookSignature; applyBillingEvent stays.
const SECRET = () => process.env.BILLING_WEBHOOK_SECRET || 'flowpilot-test-webhook-secret';
export const TEST_CARD = { number: '4242 4242 4242 4242', expiry: '12/34', cvc: '123', note: 'Mock gateway test card — any future expiry/CVC works. Use 4000 0000 0000 0002 to simulate a declined payment.' };

export function signWebhook(payload) {
  return crypto.createHmac('sha256', SECRET()).update(JSON.stringify(payload)).digest('hex');
}
export function verifyWebhookSignature(payload, signature) {
  if (!signature) return false;
  const expected = signWebhook(payload);
  const a = Buffer.from(expected), b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Downgrade behaviour (documented): keep the oldest N websites active
// (N = new plan limit), pause the rest. Nothing is deleted; upgrading
// again lets the user unpause. Schedules faster than the new plan allows
// are slowed to the plan minimum.
export function applyPlanToWebsites(user) {
  const plan = PLANS[user.plan] || PLANS.free;
  const sites = [...db.websites.values()].filter((w) => w.userId === user.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  sites.forEach((site, i) => {
    if (i >= plan.maxWebsites) site.paused = true;
    const minutes = { '15min': 15, hourly: 60, daily: 1440, weekly: 10080 }[site.schedule] || 1440;
    if (minutes < plan.minIntervalMinutes) site.schedule = plan.minIntervalMinutes <= 15 ? '15min' : plan.minIntervalMinutes <= 60 ? 'hourly' : 'daily';
  });
}
// Idempotent event application: each event id is processed at most once,
// so gateway webhook retries cannot double-apply a plan change.
export function applyBillingEvent(event) {
  if (db.events.some((e) => e.id === event.id)) return { duplicate: true };
  const user = db.users.get(event.data?.userId);
  if (!user) return { error: 'Unknown user in billing event.' };
  db.events.push({ id: event.id, type: event.type, at: now() });
  switch (event.type) {
    case 'payment.succeeded':
    case 'subscription.plan_changed':
      if (PLANS[event.data.plan]) user.plan = event.data.plan;
      user.subscription = { status: 'active', provider: 'mock', updatedAt: now() };
      break;
    case 'subscription.cancelled':
      user.plan = 'free';
      user.subscription = { status: 'cancelled', provider: 'mock', updatedAt: now() };
      break;
    case 'payment.failed':
      user.subscription = { ...user.subscription, status: 'past_due', updatedAt: now() };
      break;
    default:
      return { error: `Unhandled event type ${event.type}` };
  }
  applyPlanToWebsites(user);
  return { applied: true, plan: user.plan };
}
export function createCheckout(user, planId, cardNumber) {
  const plan = PLANS[planId];
  if (!plan) return { error: 'Unknown plan.' };
  const digits = String(cardNumber || '').replace(/\D/g, '');
  const declined = digits === '4000000000000002';
  const event = {
    id: `evt_${crypto.randomUUID()}`,
    type: declined ? 'payment.failed' : planId === 'free' ? 'subscription.cancelled' : 'payment.succeeded',
    data: { userId: user.id, plan: planId, amountInr: plan.priceInr },
  };
  // Simulate the gateway calling our webhook: sign + verify + apply,
  // exactly the path POST /api/billing/webhook takes for external calls.
  const signature = signWebhook(event);
  if (!verifyWebhookSignature(event, signature)) return { error: 'Webhook verification failed.' };
  const result = applyBillingEvent(event);
  return { ...result, declined, eventType: event.type };
}
