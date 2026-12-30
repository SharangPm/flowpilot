import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

// Data layer. Production path: MongoDB Atlas via MONGODB_URI (Mongoose
// models in models.js). Demo path: seeded in-memory store so reviewers can
// click through with zero setup on Vercel's ephemeral filesystem — the
// route/service code is identical either way because it only talks to
// this module. See DECISIONS.md.
export const db = {
  users: new Map(),       // id -> user
  websites: new Map(),    // id -> website
  runs: new Map(),        // id -> audit run
  refreshTokens: new Map(), // tokenHash -> { userId, familyId, expiresAt, revoked }
  resetTokens: new Map(), // tokenHash -> { userId, expiresAt, used }
  events: [],             // billing webhook events processed (idempotency log)
};
export const id = () => crypto.randomUUID();
export const now = () => new Date().toISOString();
export const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex');

function seed() {
  if (db.users.size) return;
  const mk = (name, email, password, role, plan) => {
    const u = { id: id(), name, email, passwordHash: bcrypt.hashSync(password, 10), role, plan, disabled: false, createdAt: now(), subscription: { status: plan === 'free' ? 'none' : 'active', provider: 'mock', updatedAt: now() } };
    db.users.set(u.id, u); return u;
  };
  mk('FlowPilot Admin', 'admin@flowpilot.demo', 'Admin123!', 'admin', 'business');
  const demo = mk('Demo User', 'demo@flowpilot.demo', 'Demo123!', 'user', 'pro');
  const site = { id: id(), userId: demo.id, url: 'https://example.com', name: 'example.com', schedule: 'daily', paused: false, createdAt: now(), lastRunAt: null, nextRunAt: new Date(Date.now() + 864e5).toISOString() };
  db.websites.set(site.id, site);
  const run = {
    id: id(), websiteId: site.id, userId: demo.id, status: 'completed', trigger: 'seed',
    runKey: `seed:${site.id}`, attempts: 1, startedAt: now(), finishedAt: now(), error: null,
    report: {
      url: site.url, fetchedAt: now(), overallScore: 72,
      categoryScores: { seo: 65, performance: 88, accessibility: 70, bestPractices: 66 },
      pagesCrawled: 1,
      checks: { https: true, statusCode: 200, responseTimeMs: 182, pageSizeKb: 1.2, title: 'Example Domain', metaDescription: null, h1Count: 1, images: 0, imagesMissingAlt: 0, internalLinks: 0, robotsTxt: false, sitemapXml: false, structuredData: false },
      issues: [
        { severity: 'high', category: 'seo', message: 'Missing meta description', page: site.url },
        { severity: 'medium', category: 'seo', message: 'No robots.txt found', page: site.url },
        { severity: 'medium', category: 'seo', message: 'No sitemap.xml found', page: site.url },
        { severity: 'low', category: 'seo', message: 'No structured data (schema.org) found', page: site.url },
      ],
      pages: [{ url: site.url, statusCode: 200, title: 'Example Domain' }],
    },
    suggestions: [
      { category: 'seo', priority: 'high', title: 'Add a meta description', detail: 'The audit found no meta description. Add a 140–160 character summary so search results show a useful snippet instead of random page text.', basedOn: 'Missing meta description' },
      { category: 'seo', priority: 'medium', title: 'Publish robots.txt and sitemap.xml', detail: 'Neither file was found. A sitemap helps crawlers discover pages; robots.txt controls what they index.', basedOn: 'No robots.txt / sitemap.xml found' },
    ],
    aiSource: 'rule-engine',
  };
  db.runs.set(run.id, run);
  site.lastRunAt = run.finishedAt;
}
seed();

export const userByEmail = (email) => [...db.users.values()].find((u) => u.email === String(email).toLowerCase().trim());
export const publicUser = (u) => u && ({ id: u.id, name: u.name, email: u.email, role: u.role, plan: u.plan, disabled: u.disabled, createdAt: u.createdAt, subscription: u.subscription });
