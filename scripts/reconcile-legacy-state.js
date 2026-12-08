'use strict';

// Read-only count reconciliation for the legacy JSON state and tenant tables.
// It never applies migrations or changes production data.
const { Client } = require('pg');
const LEGACY_ORG_ID = '00000000-0000-4000-8000-000000000001';

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable test database.');
  if (url === (process.env.DATABASE_URL || '')) throw new Error('Refusing to inspect DATABASE_URL as the test target.');
  if (process.env.TEST_DATABASE_CONFIRM !== 'I_UNDERSTAND_THIS_IS_A_DISPOSABLE_TEST_DATABASE') {
    throw new Error('Set the explicit disposable-database confirmation before running.');
  }
  const parsed = new URL(url);
  if (/cold-snow-88686129/i.test(parsed.hostname)) throw new Error('Refusing the known production Neon project.');
  if (!/test|sandbox|ci/i.test(decodeURIComponent(parsed.pathname.slice(1)))) {
    throw new Error('Test database name must contain test, sandbox, or ci.');
  }

  const client = new Client({
    connectionString: url,
    ssl: process.env.TEST_DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000
  });
  await client.connect();
  try {
    const legacy = await client.query('SELECT payload FROM app_state WHERE id = 1');
    if (!legacy.rows[0]) throw new Error('Legacy app_state row is missing; reconciliation cannot proceed.');
    const state = legacy.rows[0].payload || {};
    const checks = [
      ['users', Array.isArray(state.users) ? state.users.length : 0,
        'SELECT COUNT(*)::int AS count FROM organization_memberships WHERE organization_id=$1'],
      ['contacts', Array.isArray(state.contacts) ? state.contacts.length : 0,
        'SELECT COUNT(*)::int AS count FROM contacts WHERE organization_id=$1'],
      ['templates', Array.isArray(state.templates) ? state.templates.length : 0,
        'SELECT COUNT(*)::int AS count FROM message_templates WHERE organization_id=$1'],
      ['messages', Array.isArray(state.messages) ? state.messages.length : 0,
        'SELECT COUNT(*)::int AS count FROM messages WHERE organization_id=$1'],
      ['payments', Array.isArray(state.payments) ? state.payments.length : 0,
        'SELECT COUNT(*)::int AS count FROM payment_submissions WHERE organization_id=$1']
    ];
    const results = [];
    for (const [name, legacyCount, sql] of checks) {
      const relational = await client.query(sql, [LEGACY_ORG_ID]);
      const relationalCount = Number(relational.rows[0].count);
      results.push({ entity: name, legacyCount, relationalCount, matches: legacyCount === relationalCount });
    }
    const [settings, subscriptions, organization] = await Promise.all([
      client.query('SELECT COUNT(*)::int AS count FROM organization_settings WHERE organization_id=$1', [LEGACY_ORG_ID]),
      client.query('SELECT COUNT(*)::int AS count FROM organization_subscriptions WHERE organization_id=$1', [LEGACY_ORG_ID]),
      client.query('SELECT COUNT(*)::int AS count FROM organizations WHERE id=$1', [LEGACY_ORG_ID])
    ]);
    results.push(
      { entity: 'organization', legacyCount: 1, relationalCount: Number(organization.rows[0].count), matches: Number(organization.rows[0].count) === 1 },
      { entity: 'settings', legacyCount: 1, relationalCount: Number(settings.rows[0].count), matches: Number(settings.rows[0].count) === 1 },
      { entity: 'subscription', legacyCount: 1, relationalCount: Number(subscriptions.rows[0].count), matches: Number(subscriptions.rows[0].count) === 1 }
    );
    const report = {
      checkedAt: new Date().toISOString(),
      organizationId: LEGACY_ORG_ID,
      source: 'app_state id=1',
      target: 'legacy-default organization',
      readOnly: true,
      countChecks: results,
      allCountsMatch: results.every(item => item.matches),
      limitation: 'Count parity is necessary but not sufficient. Field-level reconciliation, password/session validation, and backup/restore verification are separate cutover gates.'
    };
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    if (!report.allCountsMatch) process.exitCode = 2;
  } finally {
    await client.end();
  }
}

main().catch(error => {
  process.stderr.write('Legacy reconciliation failed: ' + error.message + '\n');
  process.exitCode = 1;
});
