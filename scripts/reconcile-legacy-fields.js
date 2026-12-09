'use strict';

// Field-level legacy JSONB -> tenant PostgreSQL reconciliation.
// Read-only by design: never mutates either source or target. Run against a
// disposable Neon branch using TEST_DATABASE_URL and explicit confirmation.
const { Client } = require('pg');
const ORG_ID = '00000000-0000-4000-8000-000000000001';

const iso = value => value == null || value === '' ? null : new Date(value).toISOString();
const text = value => value == null ? null : String(value);
const bool = value => value == null ? null : Boolean(value);
const number = value => value == null ? null : Number(value);

function compareField(entity, recordId, field, sourceValue, targetValue, sourcePresent = true, targetPresent = true) {
  let status = 'matched';
  if (!sourcePresent || !targetPresent || sourceValue == null && targetValue == null) status = 'missing';
  else if (sourceValue !== targetValue) status = 'mismatched';
  return { entity, recordId: String(recordId), field, status };
}

function reconcileRows(entity, legacyRows, targetRows, key, fields) {
  const targetById = new Map(targetRows.map(row => [String(row[key]), row]));
  const sourceIds = new Set();
  const checks = [];
  for (const source of legacyRows) {
    const id = String(source?.[key] ?? '');
    sourceIds.add(id);
    const target = targetById.get(id);
    for (const field of fields) {
      const sourceRaw = field.source(source);
      const targetRaw = target ? field.target(target) : undefined;
      const sourcePresent = field.sourcePresent ? field.sourcePresent(source) : sourceRaw !== undefined;
      const targetPresent = !!target && (field.targetPresent ? field.targetPresent(target) : targetRaw !== undefined);
      checks.push(compareField(entity, id || '(missing-id)', field.name,
        field.normalize ? field.normalize(sourceRaw) : text(sourceRaw),
        field.normalize ? field.normalize(targetRaw) : text(targetRaw),
        sourcePresent, targetPresent));
    }
  }
  for (const target of targetRows) {
    if (!sourceIds.has(String(target[key]))) checks.push({
      entity, recordId: String(target[key]), field: 'LegacyRecord', status: 'mismatched',
      detail: 'Target record has no legacy source record'
    });
  }
  return checks;
}

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL to a disposable Neon test/restore branch.');
  if (url === (process.env.DATABASE_URL || '')) throw new Error('Refusing to inspect DATABASE_URL as the test target.');
  if (process.env.TEST_DATABASE_CONFIRM !== 'I_UNDERSTAND_THIS_IS_A_DISPOSABLE_TEST_DATABASE') {
    throw new Error('Set TEST_DATABASE_CONFIRM to the explicit disposable-database confirmation.');
  }
  const parsed = new URL(url);
  if (/cold-snow-88686129/i.test(parsed.hostname)) {
    if (process.env.ALLOW_NEON_TEST_PROJECT !== 'I_CONFIRM_NEON_TEST_BRANCH_ONLY') {
      throw new Error('Set ALLOW_NEON_TEST_PROJECT only after confirming this URL is an isolated Neon test branch.');
    }
  }
  const client = new Client({ connectionString: url,
    ssl: process.env.TEST_DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000 });
  await client.connect();
  try {
    const legacyResult = await client.query('SELECT payload FROM app_state WHERE id = 1');
    if (!legacyResult.rows[0]) throw new Error('Legacy app_state row is missing.');
    const state = legacyResult.rows[0].payload || {};
    const [users, contacts, templates, messages, payments, settings, subscriptions] = await Promise.all([
      client.query('SELECT u.id,u.name,u.username,u.active,u.created_at,u.updated_at FROM app_users u JOIN organization_memberships m ON m.user_id=u.id WHERE m.organization_id=$1', [ORG_ID]),
      client.query('SELECT id,phone,name,city,offer,created_at,updated_at FROM contacts WHERE organization_id=$1', [ORG_ID]),
      client.query('SELECT id,name,category,body,created_at,updated_at FROM message_templates WHERE organization_id=$1', [ORG_ID]),
      client.query('SELECT id,phone,body,template_id,status,message_date,created_at,updated_at FROM messages WHERE organization_id=$1', [ORG_ID]),
      client.query('SELECT id,user_id,plan,amount_pkr,status,created_at,updated_at,approved_at FROM payment_submissions WHERE organization_id=$1', [ORG_ID]),
      client.query('SELECT settings,updated_at FROM organization_settings WHERE organization_id=$1', [ORG_ID]),
      client.query('SELECT plan,status,trial_started_at,activated_at,expires_at,updated_at FROM organization_subscriptions WHERE organization_id=$1', [ORG_ID])
    ]);
    const checks = [];
    const legacy = {
      users: state.users || [], contacts: state.contacts || [], templates: state.templates || [],
      messages: state.messages || [], payments: state.payments || []
    };
    checks.push(...reconcileRows('users', legacy.users, users.rows, 'id', [
      { name:'Name', source:x=>x.name, target:x=>x.name },
      { name:'User', source:x=>x.username, target:x=>x.username },
      { name:'CreatedAt', source:x=>x.createdAt, target:x=>x.created_at, normalize:iso },
      { name:'UpdatedAt', source:x=>x.updatedAt, target:x=>x.updated_at, normalize:iso }
    ]));
    checks.push(...reconcileRows('contacts', legacy.contacts, contacts.rows, 'id', [
      { name:'Name', source:x=>x.name, target:x=>x.name },
      { name:'Phone', source:x=>x.phone, target:x=>x.phone },
      { name:'CreatedAt', source:x=>x.createdAt, target:x=>x.created_at, normalize:iso },
      { name:'UpdatedAt', source:x=>x.updatedAt, target:x=>x.updated_at, normalize:iso }
    ]));
    checks.push(...reconcileRows('templates', legacy.templates, templates.rows, 'id', [
      { name:'Name', source:x=>x.name, target:x=>x.name },
      { name:'Category', source:x=>x.category, target:x=>x.category },
      { name:'Template', source:x=>x.body, target:x=>x.body },
      { name:'CreatedAt', source:x=>x.createdAt, target:x=>x.created_at, normalize:iso },
      { name:'UpdatedAt', source:x=>x.updatedAt, target:x=>x.updated_at, normalize:iso }
    ]));
    checks.push(...reconcileRows('messages', legacy.messages, messages.rows, 'id', [
      { name:'Phone', source:x=>x.phone, target:x=>x.phone },
      { name:'Message', source:x=>x.text, target:x=>x.body },
      { name:'Template', source:x=>x.templateId, target:x=>x.template_id },
      { name:'CreatedAt', source:x=>x.createdAt, target:x=>x.created_at, normalize:iso },
      { name:'UpdatedAt', source:x=>x.updatedAt, target:x=>x.updated_at, normalize:iso }
    ]));
    checks.push(...reconcileRows('payments', legacy.payments, payments.rows, 'id', [
      { name:'Plan', source:x=>x.plan, target:x=>x.plan },
      { name:'Payment', source:x=>x.amount, target:x=>x.amount_pkr, normalize:number },
      { name:'User', source:x=>x.userId, target:x=>x.user_id },
      { name:'CreatedAt', source:x=>x.createdAt, target:x=>x.created_at, normalize:iso },
      { name:'UpdatedAt', source:x=>x.updatedAt, target:x=>x.updated_at, normalize:iso }
    ]));
    const legacySettings = state.settings || {};
    const targetSettings = settings.rows[0]?.settings || {};
    for (const key of ['businessName','whatsappNumber','defaultMessage','autoReplyEnabled','autoReplyText']) {
      const a = legacySettings[key], b = targetSettings[key];
      checks.push(compareField('settings', ORG_ID, key, text(a), text(b),
        Object.prototype.hasOwnProperty.call(legacySettings,key), Object.prototype.hasOwnProperty.call(targetSettings,key)));
    }
    const legacyPlan = state.subscription || {}, targetPlan = subscriptions.rows[0] || {};
    for (const [field, sourceKey, targetKey, normalize] of [
      ['Plan','plan','plan',text],['Payment','status','status',text],
      ['CreatedAt','trialStartedAt','trial_started_at',iso],['UpdatedAt','updatedAt','updated_at',iso]
    ]) {
      checks.push(compareField('subscription', ORG_ID, field, normalize(legacyPlan[sourceKey]), normalize(targetPlan[targetKey]),
        Object.prototype.hasOwnProperty.call(legacyPlan,sourceKey), Object.prototype.hasOwnProperty.call(targetPlan,targetKey)));
    }
    const counts = Object.fromEntries(['matched','mismatched','missing'].map(status => [status, checks.filter(x=>x.status===status).length]));
    const report = {
      generatedAt: new Date().toISOString(), source: 'app_state.payload JSONB (id=1)',
      target: 'normalized tenant tables', organizationId: ORG_ID, readOnly: true,
      counts, totalFieldChecks: checks.length, integrityVerified: counts.mismatched===0 && counts.missing===0,
      records: { users:legacy.users.length, contacts:legacy.contacts.length, templates:legacy.templates.length,
        messages:legacy.messages.length, payments:legacy.payments.length },
      checks,
      remediation: 'Do not auto-overwrite either side. Resolve mismatches using the authoritative source record, then rerun this read-only report.'
    };
    process.stdout.write(JSON.stringify(report,null,2)+'\\n');
    if (!report.integrityVerified) process.exitCode = 2;
  } finally { await client.end(); }
}
main().catch(error=>{ process.stderr.write('Field reconciliation failed: '+error.message+'\\n'); process.exitCode=1; });
