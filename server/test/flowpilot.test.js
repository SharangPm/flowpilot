import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLANS, scheduleAllowed, canAddWebsite } from '../src/plans.js';
import { parsePublicUrl, isPrivateIp } from '../src/ssrf.js';
import { scoreReport, robotsAllows } from '../src/audit.js';
import { ruleSuggestions } from '../src/ai.js';
import { signWebhook, verifyWebhookSignature, applyBillingEvent } from '../src/billing.js';
import { issueTokens, rotateRefreshToken, createResetToken, consumeResetToken } from '../src/auth.js';
import { db, userByEmail } from '../src/store.js';

test('plan limits: Free = 1 site, daily fastest, no AI', () => {
  assert.equal(canAddWebsite('free', 0), true);
  assert.equal(canAddWebsite('free', 1), false);
  assert.equal(canAddWebsite('pro', 9), true);
  assert.equal(canAddWebsite('business', 500), true);
  assert.equal(scheduleAllowed('free', 'hourly'), false);
  assert.equal(scheduleAllowed('free', 'daily'), true);
  assert.equal(scheduleAllowed('pro', 'hourly'), true);
  assert.equal(scheduleAllowed('pro', '15min'), false);
  assert.equal(scheduleAllowed('business', '15min'), true);
  assert.equal(PLANS.free.aiSuggestions, false);
});
test('SSRF guard blocks private/local/non-http URLs', () => {
  assert.ok(parsePublicUrl('http://localhost:5000').error);
  assert.ok(parsePublicUrl('http://127.0.0.1/admin').error);
  assert.ok(parsePublicUrl('http://169.254.169.254/latest/meta-data').error);
  assert.ok(parsePublicUrl('file:///etc/passwd').error);
  assert.ok(parsePublicUrl('not a url').error);
  assert.equal(parsePublicUrl('https://example.com').url.hostname, 'example.com');
  assert.equal(isPrivateIp('192.168.1.1'), true);
  assert.equal(isPrivateIp('8.8.8.8'), false);
});
test('scoring deducts per severity and stays in 0..100', () => {
  const clean = scoreReport({ https: true }, []);
  assert.equal(clean.overallScore, 100);
  const bad = scoreReport({ https: false }, [
    { severity: 'high', category: 'seo', message: 'x' },
    { severity: 'medium', category: 'accessibility', message: 'y' },
  ]);
  assert.ok(bad.overallScore < 100 && bad.overallScore >= 0);
  assert.equal(bad.categoryScores.seo, 82);
});
test('robots.txt disallow is respected', () => {
  const robots = 'User-agent: *\nDisallow: /private\n';
  assert.equal(robotsAllows(robots, '/private/page'), false);
  assert.equal(robotsAllows(robots, '/public'), true);
  assert.equal(robotsAllows(null, '/anything'), true);
});
test('rule suggestions are grounded in report issues', () => {
  const s = ruleSuggestions({ overallScore: 60, issues: [{ severity: 'high', category: 'seo', message: 'Missing meta description' }] });
  assert.equal(s.length, 1);
  assert.match(s[0].title, /meta description/i);
  assert.equal(s[0].basedOn, 'Missing meta description');
});
test('webhook signature verification + idempotent apply', () => {
  const demo = userByEmail('demo@flowpilot.demo');
  const event = { id: 'evt_test_1', type: 'payment.succeeded', data: { userId: demo.id, plan: 'business' } };
  assert.equal(verifyWebhookSignature(event, signWebhook(event)), true);
  assert.equal(verifyWebhookSignature(event, 'deadbeef'), false);
  assert.equal(applyBillingEvent(event).applied, true);
  assert.equal(demo.plan, 'business');
  assert.equal(applyBillingEvent(event).duplicate, true); // retry-safe
  demo.plan = 'pro'; // restore seed state for other tests
});
test('refresh rotation: old token dies, reuse revokes family', () => {
  const demo = userByEmail('demo@flowpilot.demo');
  const first = issueTokens(demo);
  const rotated = rotateRefreshToken(first.refreshToken);
  assert.ok(rotated.tokens?.accessToken);
  assert.notEqual(rotated.tokens.refreshToken, first.refreshToken);
  const reuse = rotateRefreshToken(first.refreshToken); // replay old token
  assert.match(reuse.error, /reuse/i);
  const afterRevoke = rotateRefreshToken(rotated.tokens.refreshToken);
  assert.ok(afterRevoke.error); // whole family revoked
});
test('reset token is single-use', () => {
  const demo = userByEmail('demo@flowpilot.demo');
  const token = createResetToken(demo);
  assert.equal(consumeResetToken(token)?.id, demo.id);
  assert.equal(consumeResetToken(token), null);
});
test('seeded demo account exists on Pro plan', () => {
  const demo = userByEmail('demo@flowpilot.demo');
  assert.ok(demo && demo.plan === 'pro');
  assert.ok([...db.websites.values()].some((w) => w.userId === demo.id));
});
