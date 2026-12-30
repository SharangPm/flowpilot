import dns from 'node:dns/promises';
import net from 'node:net';

// SSRF guard for the user-supplied audit URL. The crawler must only ever
// fetch public http(s) sites — never localhost, private LAN ranges,
// link-local/cloud metadata endpoints, or non-http schemes.
const PRIVATE_V4 = [
  /^10\./, /^127\./, /^0\./, /^169\.254\./, /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./, /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];
export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return PRIVATE_V4.some((re) => re.test(ip));
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return lower === '::1' || lower.startsWith('fe80') || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('::ffff:127.') || lower.startsWith('::ffff:10.') || lower.startsWith('::ffff:192.168.');
  }
  return true; // unparseable -> treat as unsafe
}
export function parsePublicUrl(raw) {
  let url;
  try { url = new URL(String(raw).trim()); } catch { return { error: 'That does not look like a valid URL. Include https://' }; }
  if (!['http:', 'https:'].includes(url.protocol)) return { error: 'Only http:// and https:// websites can be audited.' };
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return { error: 'Local/internal addresses cannot be audited.' };
  if (net.isIP(host) && isPrivateIp(host)) return { error: 'Private IP addresses cannot be audited.' };
  url.hash = '';
  return { url };
}
// Resolve DNS and reject if ANY answer is private (DNS-rebinding defence:
// a public name pointing at 169.254.169.254 must not be crawled).
export async function assertPublicHost(url) {
  const host = url.hostname;
  if (net.isIP(host)) return; // already checked in parsePublicUrl
  let records;
  try { records = await dns.lookup(host, { all: true }); }
  catch { throw new Error(`Domain ${host} could not be resolved. Check the URL is a real, live website.`); }
  if (!records.length) throw new Error(`Domain ${host} could not be resolved.`);
  for (const r of records) {
    if (isPrivateIp(r.address)) throw new Error('That domain resolves to a private address and cannot be audited.');
  }
}
