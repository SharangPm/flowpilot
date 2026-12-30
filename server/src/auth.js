import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { db, hashToken, id } from './store.js';

const ACCESS_SECRET = process.env.JWT_SECRET || 'flowpilot-dev-access-secret';
const REFRESH_SECRET = process.env.REFRESH_SECRET || 'flowpilot-dev-refresh-secret';
export const ACCESS_TTL = '15m';
const REFRESH_TTL_MS = 7 * 24 * 3600 * 1000;

// Access token: short-lived JWT. Refresh token: opaque JWT whose SHA-256
// hash is stored server-side, so it is revocable. Every refresh ROTATES:
// the presented token is revoked and a new one in the same "family" is
// issued. Reuse of an already-rotated token = probable theft, so the
// whole family is revoked and the user must log in again.
export function issueTokens(user, familyId = id()) {
  const accessToken = jwt.sign({ sub: user.id, role: user.role, plan: user.plan }, ACCESS_SECRET, { expiresIn: ACCESS_TTL });
  const refreshToken = jwt.sign({ sub: user.id, familyId, jti: id() }, REFRESH_SECRET, { expiresIn: '7d' });
  db.refreshTokens.set(hashToken(refreshToken), { userId: user.id, familyId, expiresAt: Date.now() + REFRESH_TTL_MS, revoked: false });
  return { accessToken, refreshToken };
}
export function rotateRefreshToken(presented) {
  let payload;
  try { payload = jwt.verify(presented, REFRESH_SECRET); } catch { return { error: 'Invalid or expired refresh token. Please log in again.' }; }
  const record = db.refreshTokens.get(hashToken(presented));
  if (!record) return { error: 'Refresh token not recognised. Please log in again.' };
  if (record.revoked) {
    // Reuse detected — revoke the entire family.
    for (const r of db.refreshTokens.values()) if (r.familyId === record.familyId) r.revoked = true;
    return { error: 'Refresh token reuse detected. All sessions revoked; please log in again.' };
  }
  if (record.expiresAt < Date.now()) return { error: 'Refresh token expired. Please log in again.' };
  const user = db.users.get(record.userId);
  if (!user || user.disabled) return { error: 'Account is disabled.' };
  record.revoked = true; // rotation: old token dies here
  return { user, tokens: issueTokens(user, record.familyId) };
}
export function revokeRefreshToken(presented) {
  const record = presented && db.refreshTokens.get(hashToken(presented));
  if (record) record.revoked = true;
}
export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Login required.' });
  try {
    const payload = jwt.verify(token, ACCESS_SECRET);
    const user = db.users.get(payload.sub);
    if (!user) return res.status(401).json({ error: 'Account not found.' });
    if (user.disabled) return res.status(403).json({ error: 'This account has been disabled by an admin.' });
    req.user = user; next();
  } catch { return res.status(401).json({ error: 'Session expired. Please log in again.' }); }
}
export const requireAdmin = (req, res, next) =>
  req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Admin access required.' });

// Forgot-password: single-use, 30-minute token. Only its hash is stored.
// Email is mocked (console + returned in demo mode) — see DECISIONS.md.
export function createResetToken(user) {
  const token = crypto.randomBytes(32).toString('hex');
  db.resetTokens.set(hashToken(token), { userId: user.id, expiresAt: Date.now() + 30 * 60 * 1000, used: false });
  return token;
}
export function consumeResetToken(token) {
  const record = token && db.resetTokens.get(hashToken(token));
  if (!record || record.used || record.expiresAt < Date.now()) return null;
  record.used = true;
  return db.users.get(record.userId) || null;
}
