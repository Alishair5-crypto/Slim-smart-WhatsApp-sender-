'use strict';

function normalizeUsername(value) {
  const username = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) {
    const error = new Error('Username must be 3–40 characters (letters, numbers, dot, underscore or hyphen).');
    error.status = 400;
    throw error;
  }
  return username;
}

function normalizeOrganizationName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 100) {
    const error = new Error('Business name must be between 2 and 100 characters.');
    error.status = 400;
    throw error;
  }
  return name;
}

async function bootstrapTenant(pool, input) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('A PostgreSQL pool is required.');
  const name = normalizeOrganizationName(input?.organizationName);
  const username = normalizeUsername(input?.username);
  const passwordHash = String(input?.passwordHash || '');
  const plan = String(input?.plan || 'FREE').toUpperCase();
  if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash)) {
    const error = new Error('A valid application-generated password hash is required.');
    error.status = 400;
    throw error;
  }
  if (!['FREE', 'PRO', 'BUSINESS'].includes(plan)) {
    const error = new Error('Unsupported subscription plan.');
    error.status = 400;
    throw error;
  }

  const { rows } = await pool.query(
    'SELECT * FROM public.bootstrap_tenant($1,$2,$3,$4)',
    [name, username, passwordHash, plan]
  );
  const row = rows[0];
  if (!row) throw new Error('Tenant bootstrap function returned no organization.');
  return {
    organization: { id: row.organization_id, name: row.organization_name, slug: row.organization_slug },
    user: { id: row.owner_user_id, username: row.username, active: true },
    subscription: { plan: row.subscription_plan, status: row.subscription_status }
  };
}

// Backward-compatible service name; tenant creation is exclusively delegated
// to the SECURITY DEFINER database function. No table INSERTs occur here.
async function createOrganizationAndOwner(pool, input) {
  return bootstrapTenant(pool, {
    organizationName: input?.organizationName,
    username: input?.username,
    passwordHash: input?.passwordHash,
    plan: input?.plan || 'FREE'
  });
}

async function bootstrapPlatformAdmin(pool, input) {
  if (!pool || typeof pool.query !== 'function') throw new TypeError('A PostgreSQL pool is required.');
  const username = normalizeUsername(input?.username);
  const passwordHash = String(input?.passwordHash || '');
  if (!/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(passwordHash)) {
    const error = new Error('A valid application-generated password hash is required.');
    error.status = 400;
    throw error;
  }
  const { rows } = await pool.query(
    'SELECT * FROM public.bootstrap_platform_admin($1,$2)',
    [username, passwordHash]
  );
  const row = rows[0];
  if (!row) throw new Error('Platform-admin bootstrap function returned no account.');
  return {
    organization: { id: row.organization_id, name: row.organization_name },
    user: { id: row.owner_user_id, username: row.username },
    role: row.role
  };
}

async function findTenantLogin(pool, username) {
  const normalized = normalizeUsername(username);
  const { rows } = await pool.query(
    'SELECT * FROM app_find_login_memberships($1)',
    [normalized]
  );
  if (rows.length > 1) {
    const error = new Error('This account belongs to multiple workspaces. Workspace selection must be completed before login.');
    error.status = 409;
    throw error;
  }
  return rows[0] || null;
}

module.exports = {
  normalizeUsername,
  normalizeOrganizationName,
  bootstrapTenant,
  bootstrapPlatformAdmin,
  createOrganizationAndOwner,
  findTenantLogin
};
