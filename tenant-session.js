'use strict';

const crypto = require('node:crypto');
const { requireTenantContext, withOrganizationTransaction } = require('./tenant-context');

const ROLES = new Set(['owner', 'admin', 'user']);

function signature(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest();
}

function issueTenantSession({ userId, organizationId, role }, secret, now = Date.now()) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) {
    throw new TypeError('SESSION_SECRET must contain at least 32 bytes.');
  }
  const context = requireTenantContext({ userId, organizationId });
  if (!ROLES.has(role)) throw new TypeError('A valid organization membership role is required.');
  const payload = {
    uid: context.userId,
    oid: context.organizationId,
    role,
    iat: now,
    exp: now + 8 * 60 * 60 * 1000
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return encoded + '.' + signature(encoded, secret).toString('base64url');
}

function verifyTenantSession(token, secret, now = Date.now()) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) return null;
  const value = String(token || '');
  if (value.length > 2048) return null;
  const parts = value.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const supplied = Buffer.from(parts[1], 'base64url');
    const expected = signature(parts[0], secret);
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
    const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const context = requireTenantContext({ userId: payload.uid, organizationId: payload.oid });
    if (!ROLES.has(payload.role) || !Number.isFinite(payload.exp) || payload.exp <= now) return null;
    if (!Number.isFinite(payload.iat) || payload.iat > now + 60_000) return null;
    return { userId: context.userId, organizationId: context.organizationId, role: payload.role, expiresAt: payload.exp };
  } catch {
    return null;
  }
}

// Membership and active-user state are re-read from PostgreSQL so a removed
// member or disabled account cannot keep using a still-valid signed cookie.
async function resolveTenantSession(pool, token, secret, now = Date.now()) {
  const session = verifyTenantSession(token, secret, now);
  if (!session || !pool || typeof pool.connect !== 'function') return null;
  const rows = await withOrganizationTransaction(
    pool,
    { userId: session.userId, organizationId: session.organizationId },
    async client => {
      const result = await client.query(
        `SELECT u.id AS user_id, u.name, u.username, m.organization_id, m.role
           FROM app_users u
           JOIN organization_memberships m ON m.user_id = u.id
          WHERE u.id = $1
            AND m.organization_id = $2
            AND m.role = $3
            AND u.active = TRUE
          LIMIT 1`,
        [session.userId, session.organizationId, session.role]
      );
      return result.rows;
    }
  );
  if (!rows[0]) return null;
  return {
    userId: rows[0].user_id,
    organizationId: rows[0].organization_id,
    role: rows[0].role,
    name: rows[0].name,
    username: rows[0].username
  };
}

module.exports = { issueTenantSession, verifyTenantSession, resolveTenantSession };
