'use strict';

const crypto = require('node:crypto');
const { bootstrapTenant, bootstrapPlatformAdmin, normalizeOrganizationName, normalizeUsername } = require('./tenant-auth');

const PRODUCTION_PROJECT_ID = 'prj_hEaC9LVANYu9wvd3wYdN2ufbibr4';

function validPassword(value) {
  const password = String(value || '');
  return password.length >= 12 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /[0-9]/.test(password);
}

function createTenantProvisioningHandlers({ pool, hashPassword, env = process.env }) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('A PostgreSQL pool is required.');
  if (typeof hashPassword !== 'function') throw new TypeError('A password hashing function is required.');

  const token = String(env.STAGING_BOOTSTRAP_TOKEN || '');
  const projectId = String(env.VERCEL_PROJECT_ID || '');
  const stagingProjectId = String(env.STAGING_VERCEL_PROJECT_ID || '');
  const enabled = env.STAGING_BOOTSTRAP_ENABLED === 'true'
    && projectId.length > 0
    && projectId === stagingProjectId
    && projectId !== PRODUCTION_PROJECT_ID
    && token.length >= 32;

  function authorize(req, res, next) {
    if (!enabled) return res.status(404).json({ error: 'Staging provisioning is disabled.' });
    const supplied = String(req.get?.('x-staging-bootstrap-token')
      || req.headers?.['x-staging-bootstrap-token'] || '');
    const a = Buffer.from(token);
    const b = Buffer.from(supplied);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Staging provisioning authorization required.' });
    }
    next();
  }

  async function bootstrapTenantHandler(req, res) {
    try {
      const organizationName = normalizeOrganizationName(req.body?.orgName);
      const username = normalizeUsername(req.body?.ownerUsername);
      const password = String(req.body?.ownerPassword || '');
      const plan = String(req.body?.plan || 'FREE').toUpperCase();
      if (!validPassword(password)) {
        return res.status(400).json({ error: 'Password must be 12+ characters with uppercase, lowercase and a number.' });
      }
      if (!['FREE', 'PRO', 'BUSINESS'].includes(plan)) {
        return res.status(400).json({ error: 'Choose a valid subscription plan.' });
      }
      const result = await bootstrapTenant(pool, {
        organizationName,
        username,
        passwordHash: hashPassword(password),
        plan
      });
      return res.status(201).json({
        ok: true,
        organization: result.organization,
        owner: { id: result.user.id, username: result.user.username, role: 'owner' },
        subscription: result.subscription
      });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      if (error.code === '23505') return res.status(409).json({ error: 'That username is already registered.' });
      console.error('Staging tenant bootstrap failed:', error.message);
      return res.status(503).json({ error: 'Tenant provisioning is temporarily unavailable.' });
    }
  }

  async function createPlatformAdminHandler(req, res) {
    try {
      const username = normalizeUsername(req.body?.username);
      const password = String(req.body?.password || '');
      if (!validPassword(password)) {
        return res.status(400).json({ error: 'Password must be 12+ characters with uppercase, lowercase and a number.' });
      }
      const result = await bootstrapPlatformAdmin(pool, {
        username,
        passwordHash: hashPassword(password)
      });
      return res.status(201).json({
        ok: true,
        organization: result.organization,
        admin: { id: result.user.id, username: result.user.username, role: 'platform_admin' }
      });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      if (error.code === '23505') return res.status(409).json({ error: 'A platform admin already exists or that username is already registered.' });
      console.error('Staging platform-admin bootstrap failed:', error.message);
      return res.status(503).json({ error: 'Platform-admin provisioning is temporarily unavailable.' });
    }
  }

  return {
    bootstrapTenant: [authorize, bootstrapTenantHandler],
    createPlatformAdmin: [authorize, createPlatformAdminHandler],
    enabled
  };
}

module.exports = { createTenantProvisioningHandlers, validPassword, PRODUCTION_PROJECT_ID };
