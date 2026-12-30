import * as cheerio from 'cheerio';
import { parsePublicUrl, assertPublicHost } from './ssrf.js';

const UA = 'FlowPilotBot/1.0 (+https://github.com/SharangPm/flowpilot; website audit)';
const TIMEOUT_MS = 8000;
const MAX_PAGES = 6; // homepage + up to 5 internal pages

async function fetchWithTimeout(url, { method = 'GET' } = {}) {
  const started = Date.now();
  const res = await fetch(url, { method, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': UA, accept: 'text/html,*/*' } });
  return { res, ms: Date.now() - started };
}
// Minimal robots.txt respect: honour "User-agent: *" Disallow prefixes.
export function robotsAllows(robotsText, path) {
  if (!robotsText) return true;
  let applies = false;
  for (const raw of robotsText.split('\n')) {
    const line = raw.trim();
    if (/^user-agent:/i.test(line)) applies = line.split(':')[1].trim() === '*';
    else if (applies && /^disallow:/i.test(line)) {
      const prefix = line.split(':').slice(1).join(':').trim();
      if (prefix && path.startsWith(prefix)) return false;
    }
  }
  return true;
}
function analysePage(url, html, statusCode, ms) {
  const $ = cheerio.load(html);
  const title = $('title').first().text().trim() || null;
  const metaDescription = $('meta[name="description"]').attr('content')?.trim() || null;
  const h1Count = $('h1').length;
  const images = $('img').length;
  const imagesMissingAlt = $('img').filter((_, el) => !($(el).attr('alt') || '').trim()).length;
  const structuredData = $('script[type="application/ld+json"]').length > 0;
  const origin = new URL(url).origin;
  const internalLinks = new Set();
  $('a[href]').each((_, el) => {
    try {
      const href = new URL($(el).attr('href'), url);
      if (href.origin === origin && ['http:', 'https:'].includes(href.protocol)) { href.hash = ''; internalLinks.add(href.toString()); }
    } catch { /* ignore malformed hrefs */ }
  });
  return { url, statusCode, responseTimeMs: ms, pageSizeKb: Math.round((html.length / 1024) * 10) / 10, title, metaDescription, h1Count, images, imagesMissingAlt, structuredData, internalLinks: [...internalLinks] };
}
export function scoreReport(checks, issues) {
  // Simple, documented scoring: start each category at 100, subtract per
  // issue severity. Overall = weighted mean. See DECISIONS.md.
  const penalty = { high: 18, medium: 10, low: 5 };
  const cats = { seo: 100, performance: 100, accessibility: 100, bestPractices: 100 };
  const map = { seo: 'seo', performance: 'performance', accessibility: 'accessibility', 'best-practices': 'bestPractices' };
  for (const issue of issues) {
    const key = map[issue.category] || 'bestPractices';
    cats[key] = Math.max(0, cats[key] - (penalty[issue.severity] || 5));
  }
  if (!checks.https) cats.bestPractices = Math.max(0, cats.bestPractices - 25);
  const overallScore = Math.round(cats.seo * 0.35 + cats.performance * 0.3 + cats.accessibility * 0.2 + cats.bestPractices * 0.15);
  return { categoryScores: cats, overallScore };
}

export async function auditWebsite(rawUrl) {
  const { url, error } = parsePublicUrl(rawUrl);
  if (error) throw new Error(error);
  await assertPublicHost(url);
  const origin = url.origin;
  // robots.txt + sitemap.xml probes (failures are findings, not crashes)
  let robotsText = null, sitemapXml = false;
  try { const { res } = await fetchWithTimeout(`${origin}/robots.txt`); if (res.ok) robotsText = await res.text(); } catch { /* finding */ }
  try { const { res } = await fetchWithTimeout(`${origin}/sitemap.xml`); sitemapXml = res.ok; } catch { /* finding */ }
  if (!robotsAllows(robotsText, url.pathname)) throw new Error('robots.txt disallows crawling this path, so FlowPilot did not crawl it.');

  const pages = [], issues = [], queue = [url.toString()], seen = new Set(queue);
  let home = null;
  while (queue.length && pages.length < MAX_PAGES) {
    const pageUrl = queue.shift();
    if (!robotsAllows(robotsText, new URL(pageUrl).pathname)) continue;
    let page;
    try {
      const { res, ms } = await fetchWithTimeout(pageUrl);
      const html = await res.text();
      page = analysePage(res.url || pageUrl, html.slice(0, 2_000_000), res.status, ms);
    } catch (e) {
      if (!home) throw new Error(`Could not fetch the site (${e.name === 'TimeoutError' ? 'timed out after 8s' : e.message}). It may be down or blocking crawlers.`);
      issues.push({ severity: 'medium', category: 'best-practices', message: `Internal page failed to load: ${pageUrl}`, page: pageUrl });
      continue;
    }
    pages.push(page);
    if (!home) home = page;
    for (const link of page.internalLinks) {
      if (!seen.has(link) && seen.size < 40) { seen.add(link); queue.push(link); }
    }
  }
  const checks = {
    https: url.protocol === 'https:', statusCode: home.statusCode, responseTimeMs: home.responseTimeMs,
    pageSizeKb: home.pageSizeKb, title: home.title, metaDescription: home.metaDescription,
    h1Count: home.h1Count, images: pages.reduce((a, p) => a + p.images, 0),
    imagesMissingAlt: pages.reduce((a, p) => a + p.imagesMissingAlt, 0),
    internalLinks: home.internalLinks.length, robotsTxt: Boolean(robotsText), sitemapXml,
    structuredData: pages.some((p) => p.structuredData),
  };
  const add = (severity, category, message, page = home.url) => issues.push({ severity, category, message, page });
  if (!checks.https) add('high', 'best-practices', 'Site is not served over HTTPS');
  if (checks.statusCode >= 400) add('high', 'best-practices', `Homepage returned HTTP ${checks.statusCode}`);
  if (!checks.title) add('high', 'seo', 'Missing <title> tag');
  else if (checks.title.length > 60) add('low', 'seo', `Title is ${checks.title.length} characters (aim for ≤60)`);
  if (!checks.metaDescription) add('high', 'seo', 'Missing meta description');
  if (checks.h1Count === 0) add('medium', 'seo', 'No H1 heading found');
  if (checks.h1Count > 1) add('low', 'seo', `${checks.h1Count} H1 headings found (aim for one)`);
  if (checks.imagesMissingAlt > 0) add('medium', 'accessibility', `${checks.imagesMissingAlt} of ${checks.images} images are missing alt text`);
  if (!checks.robotsTxt) add('medium', 'seo', 'No robots.txt found');
  if (!checks.sitemapXml) add('medium', 'seo', 'No sitemap.xml found');
  if (!checks.structuredData) add('low', 'seo', 'No structured data (schema.org) found');
  if (checks.responseTimeMs > 2000) add('high', 'performance', `Homepage took ${checks.responseTimeMs}ms to respond (aim for <2000ms)`);
  else if (checks.responseTimeMs > 800) add('medium', 'performance', `Homepage took ${checks.responseTimeMs}ms to respond (aim for <800ms)`);
  if (checks.pageSizeKb > 1500) add('medium', 'performance', `Homepage HTML is ${checks.pageSizeKb}KB (large; consider trimming)`);
  for (const p of pages.slice(1)) {
    if (!p.title) add('medium', 'seo', 'Internal page missing <title>', p.url);
    if (!p.metaDescription) add('low', 'seo', 'Internal page missing meta description', p.url);
  }
  const { categoryScores, overallScore } = scoreReport(checks, issues);
  return {
    url: url.toString(), fetchedAt: new Date().toISOString(), overallScore, categoryScores,
    pagesCrawled: pages.length, checks, issues,
    pages: pages.map(({ internalLinks, ...p }) => p),
  };
}
// Validate a URL before saving: format + DNS + a real test request.
export async function validateLiveWebsite(rawUrl) {
  const { url, error } = parsePublicUrl(rawUrl);
  if (error) return { error };
  try {
    await assertPublicHost(url);
    const { res } = await fetchWithTimeout(url.toString());
    await res.text().catch(() => '');
    if (res.status >= 500) return { error: `That site responded with HTTP ${res.status}. Check it is live, then try again.` };
    return { url: url.toString(), statusCode: res.status };
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? 'That site timed out. Check the URL is live and try again.' : e.message };
  }
}
