'use strict';
// Run manually with DATABASE_URL configured: npm run db:migrate:legacy
// This is an additive, transactional copy. The legacy app_state row is retained.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const LEGACY_ORG_ID = '00000000-0000-4000-8000-000000000001';
const VERSION = '001_tenant_schema_and_legacy_copy';

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000
  });
  await client.connect();
  try {
    const ddl = fs.readFileSync(path.join(__dirname, '..', 'migrations', '001_tenant_schema.sql'), 'utf8');
    await client.query(ddl);
    await client.query('BEGIN');
    await client.query('LOCK TABLE app_state IN SHARE ROW EXCLUSIVE MODE');
    const prior = await client.query('SELECT 1 FROM schema_migrations WHERE version = $1', [VERSION]);
    if (prior.rowCount) {
      await client.query('COMMIT');
      console.log('Tenant schema and legacy copy already applied.');
      return;
    }
    const result = await client.query('SELECT payload FROM app_state WHERE id = 1');
    if (!result.rows[0]) throw new Error('Legacy app_state row not found; refusing to create an empty tenant.');
    const state = result.rows[0].payload || {};
    const settings = state.settings || {};
    const subscription = state.subscription || {};

    await client.query(
      'INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING',
      [LEGACY_ORG_ID, settings.businessName || 'Legacy Business', 'legacy-default']
    );
    await client.query(
      'INSERT INTO organization_settings (organization_id, settings) VALUES ($1, $2::jsonb) ON CONFLICT (organization_id) DO NOTHING',
      [LEGACY_ORG_ID, JSON.stringify(settings)]
    );
    await client.query(
      'INSERT INTO organization_subscriptions (organization_id, plan, status, trial_started_at, activated_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (organization_id) DO NOTHING',
      [LEGACY_ORG_ID, subscription.plan || 'FREE', subscription.status || 'trial', subscription.trialStartedAt || null, subscription.activatedAt || null, subscription.expiresAt || null]
    );

    for (const user of state.users || []) {
      await client.query(
        'INSERT INTO app_users (id,name,username,password_hash,active) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING',
        [String(user.id), user.name || user.username || 'User', String(user.username), String(user.passwordHash || ''), user.active !== false]
      );
      await client.query(
        'INSERT INTO organization_memberships (organization_id,user_id,role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [LEGACY_ORG_ID, String(user.id), user.role === 'admin' ? 'owner' : 'user']
      );
    }
    for (const item of state.contacts || []) {
      await client.query(
        'INSERT INTO contacts (id,organization_id,phone,name,city,offer,consent) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING',
        [String(item.id || 'c-' + item.phone), LEGACY_ORG_ID, String(item.phone || ''), item.name || '', item.city || '', item.offer || '', item.consent === true]
      );
    }
    for (const item of state.templates || []) {
      await client.query(
        'INSERT INTO message_templates (id,organization_id,name,category,body) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING',
        [String(item.id), LEGACY_ORG_ID, item.name || 'Template', item.category || 'Promo', item.body || '']
      );
    }
    for (const item of state.messages || []) {
      await client.query(
        'INSERT INTO messages (id,organization_id,template_id,phone,body,status,message_date,created_at,confirmed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING',
        [String(item.id), LEGACY_ORG_ID, item.templateId || null, String(item.phone || ''), item.text || '', item.status || 'prepared', item.date || new Date().toISOString().slice(0,10), item.createdAt || new Date().toISOString(), item.confirmedAt || null]
      );
    }
    for (const item of state.payments || []) {
      await client.query(
        'INSERT INTO payment_submissions (id,organization_id,user_id,plan,amount_pkr,screenshot_data,status,created_at,approved_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING',
        [String(item.id), LEGACY_ORG_ID, item.userId || null, item.plan || 'PRO', Number(item.amount || 0), item.screenshot || null, item.status || 'pending', item.createdAt || new Date().toISOString(), item.approvedAt || null]
      );
    }
    await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [VERSION]);
    await client.query('COMMIT');
    console.log('Tenant schema created and legacy records copied into the legacy-default organization.');
    console.log('The original app_state row was retained unchanged. Application cutover is a separate step.');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

main().catch(error => {
  console.error('Legacy migration failed:', error.message);
  process.exitCode = 1;
});
