'use strict';

const crypto = require('node:crypto');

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

function slugBase(name) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'business';
}

async function createOrganizationAndOwner(pool, input) {
  if (!pool || typeof pool.connect !== 'function') throw new TypeError('A PostgreSQL pool is required.');
  const name = normalizeOrganizationName(input?.organizationName);
  const username = normalizeUsername(input?.username);
  const ownerName = String(input?.ownerName || '').trim().replace(/\s+/g, ' ');
  const passwordHash = String(input?.passwordHash || '');
  if (ownerName.length < 2 || ownerName.length > 100) {
    const error = new Error('Owner name must be between 2 and 100 characters.');
    error.status = 400;
    throw error;
  }
  if (!passwordHash || passwordHash.length > 512) {
    const error = new Error('A valid password hash is required.');
    error.status = 400;
    throw error;
  }

  const client = await pool.connect();
  let begun = false;
  try {
    await client.query('BEGIN');
    begun = true;
    const organizationId = crypto.randomUUID();
    const userId = 'u-' + crypto.randomUUID();
    const slug = slugBase(name) + '-' + crypto.randomBytes(4).toString('hex');
    const org = await client.query(
      'INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3) RETURNING id, name, slug',
      [organizationId, name, slug]
    );
    const user = await client.query(
      'INSERT INTO app_users (id, name, username, password_hash, active) VALUES ($1,$2,$3,$4,TRUE) RETURNING id, name, username, active',
      [userId, ownerName, username, passwordHash]
    );
    await client.query(
      'INSERT INTO organization_memberships (organization_id, user_id, role) VALUES ($1,$2,$3)',
      [organizationId, userId, 'owner']
    );
    await client.query(
      'INSERT INTO organization_settings (organization_id, settings) VALUES ($1,$2::jsonb)',
      [organizationId, JSON.stringify({ businessName: name, whatsappNumber: '', defaultMessage: 'Assalam-o-Alaikum {{name}}!', autoReplyEnabled: false, referralCode: 'SLIM' + crypto.randomBytes(4).toString('hex').toUpperCase(), referralCount: 0 })]
    );
    await client.query(
      'INSERT INTO organization_subscriptions (organization_id, plan, status, trial_started_at) VALUES ($1,$2,$3,NOW())',
      [organizationId, 'FREE', 'trial']
    );
    await client.query('COMMIT');
    begun = false;
    return { organization: org.rows[0], user: user.rows[0], role: 'owner' };
  } catch (error) {
    if (begun) await client.query('ROLLBACK').catch(() => {});
    if (error.code === '23505') {
      const conflict = new Error('That username or organization identifier is already in use.');
      conflict.status = 409;
      throw conflict;
    }
    throw error;
  } finally {
    client.release();
  }
}

async function findTenantLogin(pool, username) {
  const normalized = normalizeUsername(username);
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.username, u.password_hash, u.active,
            o.id AS organization_id, o.name AS organization_name,
            m.role
       FROM app_users u
       JOIN organization_memberships m ON m.user_id = u.id
       JOIN organizations o ON o.id = m.organization_id
      WHERE LOWER(u.username) = $1 AND u.active = TRUE
      ORDER BY m.created_at ASC
      LIMIT 2`,
    [normalized]
  );
  if (rows.length > 1) {
    const error = new Error('This account belongs to multiple workspaces. Workspace selection must be completed before login.');
    error.status = 409;
    throw error;
  }
  return rows[0] || null;
}

module.exports = { normalizeUsername, normalizeOrganizationName, createOrganizationAndOwner, findTenantLogin };
