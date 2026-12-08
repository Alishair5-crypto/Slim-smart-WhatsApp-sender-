'use strict';

// Read-only, field-level comparison of legacy app_state JSONB and the
// legacy-default tenant. Emits a machine-readable report without customer
// message bodies, payment screenshots, password hashes, or raw phone numbers.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Client } = require('pg');

const ORG = '00000000-0000-4000-8000-000000000001';
const OUTPUT = process.env.RECONCILIATION_REPORT || path.join(process.cwd(), 'reconciliation-report.json');

function stable(value) {
  if (value instanceof Date) return value.toISOString();
  if (value === undefined) return null;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  }
  if (Array.isArray(value)) return value.map(stable);
  return value;
}
function equal(a, b) {
  if (a == null && b == null) return true;
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}
function safeId(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 12);
}
function compare(entity, legacyRows, targetRows, fields, idKey = 'id') {
  const targetById = new Map(targetRows.map(row => [String(row[idKey]), row]));
  const result = [];
  for (const legacy of legacyRows) {
    const id = String(legacy[idKey] ?? '');
    const target = targetById.get(id);
    if (!target) {
      result.push({ entity, record: safeId(id), field: '*', status: 'Missing', reason: 'Target record not found' });
      continue;
    }
    for (const [field, sourceKey, targetKey, transform] of fields) {
      const sourceValue = transform ? transform(legacy[sourceKey]) : legacy[sourceKey];
      const targetValue = transform ? transform(target[targetKey]) : target[targetKey];
      const status = sourceValue === undefined || targetValue === undefined ? 'Missing'
        : equal(sourceValue, targetValue) ? 'Matched' : 'Mismatched';
      result.push({ entity, record: safeId(id), field, status });
    }
    targetById.delete(id);
  }
  for (const [id] of targetById) {
    result.push({ entity, record: safeId(id), field: '*', status: 'Mismatched', reason: 'Target-only record' });
  }
  return result;
}

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable database containing app_state and tenant tables.');
  if (url === (process.env.DATABASE_URL || '')) throw new Error('Refusing DATABASE_URL as the test target.');
  if (process.env.TEST_DATABASE_CONFIRM !== 'I_UNDERSTAND_THIS_IS_A_DISPOSABLE_TEST_DATABASE') {
    throw new Error('Set TEST_DATABASE_CONFIRM before running reconciliation.');
  }
  const parsed = new URL(url);
  if (/cold-snow-88686129/i.test(parsed.hostname)) throw new Error('Refusing the protected primary Neon project host.');
  if (!/test|sandbox|ci/i.test(decodeURIComponent(parsed.pathname.slice(1)))) {
    throw new Error('Database name must contain test, sandbox, or ci.');
  }

  const client = new Client({ connectionString: url, ssl: process.env.TEST_DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false } });
  await client.connect();
  try {
    const stateResult = await client.query('SELECT payload FROM app_state WHERE id=1');
    if (!stateResult.rows[0]) throw new Error('Legacy app_state row is missing.');
    const state = stateResult.rows[0].payload || {};
    const [users, contacts, templates, messages, payments, settings, subscriptions] = await Promise.all([
      client.query('SELECT id,name,username,password_hash,active,created_at,updated_at FROM app_users WHERE id IN (SELECT user_id FROM organization_memberships WHERE organization_id=$1)', [ORG]),
      client.query('SELECT id,name,phone,city,offer,consent,created_at,updated_at FROM contacts WHERE organization_id=$1', [ORG]),
      client.query('SELECT id,name,category,body,created_at,updated_at FROM message_templates WHERE organization_id=$1', [ORG]),
      client.query('SELECT id,phone,body,template_id,status,message_date,created_at,updated_at,confirmed_at FROM messages WHERE organization_id=$1', [ORG]),
      client.query('SELECT id,user_id,plan,amount_pkr,screenshot_data,status,created_at,updated_at,approved_at FROM payment_submissions WHERE organization_id=$1', [ORG]),
      client.query('SELECT settings,updated_at FROM organization_settings WHERE organization_id=$1', [ORG]),
      client.query('SELECT plan,status,trial_started_at,activated_at,expires_at,updated_at FROM organization_subscriptions WHERE organization_id=$1', [ORG])
    ]);

    const checks = [];
    checks.push(...compare('User', state.users || [], users.rows, [
      ['Name','name','name'], ['Username','username','username'],
      ['PasswordHash','passwordHash','password_hash'],
      ['Active','active','active'], ['CreatedAt','createdAt','created_at'],
      ['UpdatedAt','updatedAt','updated_at']
    ]));
    checks.push(...compare('Contact', state.contacts || [], contacts.rows, [
      ['Name','name','name'], ['Phone','phone','phone'], ['CreatedAt','createdAt','created_at'],
      ['UpdatedAt','updatedAt','updated_at']
    ]));
    checks.push(...compare('Template', state.templates || [], templates.rows, [
      ['Name','name','name'], ['Template','body','body'], ['Category','category','category'],
      ['CreatedAt','createdAt','created_at'], ['UpdatedAt','updatedAt','updated_at']
    ]));
    checks.push(...compare('Message', state.messages || [], messages.rows, [
      ['Phone','phone','phone'], ['Message','text','body'], ['Template','templateId','template_id'],
      ['Status','status','status'], ['CreatedAt','createdAt','created_at'],
      ['UpdatedAt','updatedAt','updated_at']
    ]));
    checks.push(...compare('Payment', state.payments || [], payments.rows, [
      ['User','userId','user_id'], ['Plan','plan','plan'], ['Payment','amount','amount_pkr',v=>v==null?null:Number(v)],
      ['Status','status','status'], ['CreatedAt','createdAt','created_at'],
      ['UpdatedAt','updatedAt','updated_at']
    ]));

    const legacySettings = state.settings || {};
    const targetSettings = settings.rows[0]?.settings || null;
    for (const key of new Set([...Object.keys(legacySettings), ...Object.keys(targetSettings || {})])) {
      checks.push({ entity: 'Settings', record: 'workspace', field: key,
        status: !targetSettings || !Object.prototype.hasOwnProperty.call(targetSettings,key) ? 'Missing'
          : equal(legacySettings[key],targetSettings[key]) ? 'Matched' : 'Mismatched' });
    }
    const legacySub = state.subscription || {};
    const targetSub = subscriptions.rows[0] || {};
    for (const [field, sourceKey, targetKey] of [
      ['Plan','plan','plan'],['Status','status','status'],['TrialStartedAt','trialStartedAt','trial_started_at'],
      ['ActivatedAt','activatedAt','activated_at'],['ExpiresAt','expiresAt','expires_at'],['UpdatedAt','updatedAt','updated_at']
    ]) {
      checks.push({ entity: 'Subscription', record: 'workspace', field,
        status: legacySub[sourceKey] === undefined || targetSub[targetKey] === undefined ? 'Missing'
          : equal(legacySub[sourceKey],targetSub[targetKey]) ? 'Matched' : 'Mismatched' });
    }

    const counts = ['Matched','Mismatched','Missing'].reduce((out,status) => {
      out[status] = checks.filter(x=>x.status===status).length; return out;
    }, {});
    const report = {
      generatedAt: new Date().toISOString(),
      source: 'app_state.payload (id=1)',
      target: 'legacy-default organization',
      organizationId: ORG,
      readOnly: true,
      privacy: 'Record identifiers are SHA-256 shortened; message text, phone numbers, payment proofs and password hashes are not included.',
      counts,
      integrityPercent: checks.length ? Number((counts.Matched / checks.length * 100).toFixed(2)) : 100,
      passed: counts.Mismatched === 0 && counts.Missing === 0,
      checks
    };
    fs.writeFileSync(OUTPUT, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    process.stdout.write(JSON.stringify({ output: OUTPUT, counts, integrityPercent: report.integrityPercent, passed: report.passed }, null, 2) + '\n');
    if (!report.passed) process.exitCode = 2;
  } finally { await client.end(); }
}
main().catch(error => { process.stderr.write('Field-level reconciliation failed: ' + error.message + '\n'); process.exitCode = 1; });
