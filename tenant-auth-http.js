'use strict';

const crypto = require('node:crypto');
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
      const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').slice(0,100);
      const username = String(req.body?.username || '').trim().toLowerCase().slice(0,160);
      const keyFor = value => crypto.createHash('sha256').update(value).digest('hex');
      const ipKey = keyFor('slim-login-ip:' + ip);
      const identityKey = keyFor('slim-login-user:' + ip + ':' + username);
      try {
        const [ipLimit, identityLimit] = await Promise.all([
          pool.query('SELECT * FROM public.app_consume_login_attempt($1, 900, 10)', [ipKey]),
          pool.query('SELECT * FROM public.app_consume_login_attempt($1, 900, 10)', [identityKey])
        ]);
        const limits = [ipLimit.rows[0], identityLimit.rows[0]];
        const blocked = limits.find(item => item && !item.allowed);
        if (blocked) {
          res.setHeader('Retry-After', String(Math.max(1, Math.ceil((new Date(blocked.reset_at).getTime() - Date.now()) / 1000))));
          return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
        }
      try {
        const account = await findTenantLogin(pool, req.body?.username);
        if (!account || !account.active || !verifyPassword(req.body?.password, account.password_hash)) {
          return res.status(401).json({ error: 'Incorrect username or password' });
        }
        await Promise.all([ipKey, identityKey].map(key => pool.query('SELECT public.app_clear_login_attempts($1)', [key])));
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
