'use strict';

const { findTenantLogin } = require('./tenant-auth');
const { issueTenantSession, resolveTenantSession } = require('./tenant-session');

function readCookie(header, name) {
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return '';
}

function createTenantAuthHandlers({ pool, secret, verifyPassword, secureCookies = false }) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('A PostgreSQL pool is required.');
  if (typeof verifyPassword !== 'function') throw new TypeError('A password verifier is required.');

  const cookie = (res, value) => {
    const attributes = ['ss_tenant_session=' + value, 'HttpOnly', 'Path=/', 'SameSite=Strict', 'Max-Age=' + (value ? 28800 : 0)];
    if (secureCookies) attributes.push('Secure');
    res.setHeader('Set-Cookie', attributes.join('; '));
  };

  return {
    async login(req, res) {
      try {
        const account = await findTenantLogin(pool, req.body?.username);
        if (!account || !account.active || !verifyPassword(req.body?.password, account.password_hash)) {
          return res.status(401).json({ error: 'Incorrect username or password' });
        }
        const token = issueTenantSession({
          userId: account.id,
          organizationId: account.organization_id,
          role: account.role
        }, secret);
        cookie(res, token);
        return res.json({
          ok: true,
          user: { id: account.id, name: account.name, username: account.username, role: account.role },
          organization: { id: account.organization_id, name: account.organization_name }
        });
      } catch (error) {
        if (error.status) return res.status(error.status).json({ error: error.message });
        return res.status(503).json({ error: 'Tenant authentication is temporarily unavailable' });
      }
    },

    async me(req, res) {
      try {
        const token = readCookie(req.headers?.cookie, 'ss_tenant_session');
        const session = await resolveTenantSession(pool, token, secret);
        if (!session) return res.status(401).json({ error: 'Tenant session expired. Please log in again.' });
        return res.json({
          user: { id: session.userId, name: session.name, username: session.username, role: session.role },
          organization: { id: session.organizationId }
        });
      } catch {
        return res.status(503).json({ error: 'Tenant session verification is temporarily unavailable' });
      }
    },

    logout(_req, res) {
      cookie(res, '');
      return res.json({ ok: true });
    }
  };
}

module.exports = { createTenantAuthHandlers, readCookie };
