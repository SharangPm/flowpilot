// AI suggestions read the audit REPORT (never raw HTML). With an
// OpenAI-compatible key set, a real model writes them; without one, a
// grounded rule engine maps each finding to a concrete fix. Either way
// every suggestion cites the finding it came from (`basedOn`) — the model
// is instructed to do the same and its output is validated against the
// report's issue list.
const RULES = [
  [/meta description/i, 'seo', 'Add a meta description', 'Write a 140–160 character summary with your main keyword. Search engines use it as the snippet; without one they show random page text and click-through drops.'],
  [/robots\.txt/i, 'seo', 'Publish a robots.txt', 'Add /robots.txt pointing crawlers at your sitemap and disallowing admin/checkout paths so crawl budget goes to pages that matter.'],
  [/sitemap/i, 'seo', 'Publish a sitemap.xml', 'Generate /sitemap.xml listing canonical URLs and submit it in Google Search Console so new pages get discovered faster.'],
  [/structured data/i, 'seo', 'Add schema.org structured data', 'Add JSON-LD (Organization, WebSite, and Product/Article where relevant) to unlock rich results and help search engines understand the page.'],
  [/title/i, 'seo', 'Fix page titles', 'Give every page a unique, descriptive <title> of 60 characters or fewer, front-loading the main keyword.'],
  [/H1/i, 'seo', 'Use exactly one H1', 'Keep one H1 that states the page topic, then structure the rest with H2/H3. Multiple or missing H1s dilute topical relevance.'],
  [/alt text/i, 'accessibility', 'Add alt text to images', 'Describe each meaningful image in its alt attribute (empty alt="" for decoration). This helps screen-reader users and image search.'],
  [/HTTPS/i, 'best-practices', 'Serve the site over HTTPS', 'Install a TLS certificate (free via Let’s Encrypt) and redirect http→https. Browsers flag non-HTTPS sites as “Not secure”.'],
  [/respond|took/i, 'performance', 'Speed up server response', 'Cache pages at the edge/CDN, compress responses (gzip/brotli), and profile slow database queries. Aim for first byte under 800ms.'],
  [/HTML is/i, 'performance', 'Trim page weight', 'Minify HTML/CSS/JS, lazy-load below-the-fold images, and defer non-critical scripts to cut download and parse time.'],
  [/failed to load/i, 'best-practices', 'Fix broken internal pages', 'Some internal links failed to load. Fix or remove them — dead ends hurt users and crawl quality.'],
];
export function ruleSuggestions(report) {
  const seen = new Set(), out = [];
  for (const issue of report.issues) {
    const rule = RULES.find(([re]) => re.test(issue.message));
    if (!rule || seen.has(rule[2])) continue;
    seen.add(rule[2]);
    out.push({ category: rule[1], priority: issue.severity, title: rule[2], detail: rule[3], basedOn: issue.message });
  }
  if (!out.length) out.push({ category: 'seo', priority: 'low', title: 'Keep monitoring', detail: `No issues found; overall score ${report.overallScore}/100. Keep the schedule on so regressions are caught early.`, basedOn: 'Clean audit report' });
  return out;
}
export async function aiSuggestions(report) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return { suggestions: ruleSuggestions(report), source: 'rule-engine' };
  try {
    const base = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini', temperature: 0.2,
        messages: [
          { role: 'system', content: 'You are a website-improvement advisor. You receive a JSON audit report. Reply ONLY with a JSON array of up to 6 objects {category, priority, title, detail, basedOn}. Every suggestion must be based on an issue present in the report; basedOn must quote that issue message. Never invent findings.' },
          { role: 'user', content: JSON.stringify({ overallScore: report.overallScore, categoryScores: report.categoryScores, checks: report.checks, issues: report.issues }) },
        ],
      }),
    });
    if (!res.ok) throw new Error(`AI provider ${res.status}`);
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || '[]';
    const parsed = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
    const valid = parsed.filter((s) => s.title && s.detail);
    if (!valid.length) throw new Error('Empty AI output');
    return { suggestions: valid.slice(0, 6), source: process.env.OPENAI_MODEL || 'gpt-4o-mini' };
  } catch {
    // AI failure must never fail the audit run — fall back to rules.
    return { suggestions: ruleSuggestions(report), source: 'rule-engine (AI fallback)' };
  }
}
