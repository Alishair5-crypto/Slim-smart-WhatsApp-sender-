'use strict';

// Real PostgreSQL RLS verification. This suite is deliberately opt-in and
// refuses the configured production DATABASE_URL or non-test database names.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { randomUUID } = require('node:crypto');

const connectionString = process.env.TEST_DATABASE_URL || '';
const runtimeRole = process.env.TEST_DATABASE_RUNTIME_ROLE || '';
const confirmation = process.env.TEST_DATABASE_CONFIRM || '';
const enabled = Boolean(connectionString && runtimeRole &&
  confirmation === 'I_UNDERSTAND_THIS_IS_A_DISPOSABLE_TEST_DATABASE');

test('real PostgreSQL two-tenant RLS isolation', { skip: !enabled }, async () => {
  assert.notEqual(connectionString, process.env.DATABASE_URL || '',
    'TEST_DATABASE_URL must not equal DATABASE_URL');
  const parsed = new URL(connectionString);
  assert.doesNotMatch(parsed.hostname, /cold-snow-88686129/i,
    'Refusing the known production Neon project host');
  assert.match(decodeURIComponent(parsed.pathname.slice(1)), /test|sandbox|ci/i,
    'Database name must contain test, sandbox, or ci');

  const admin = new Client({
    connectionString,
    ssl: process.env.TEST_DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000
  });
  await admin.connect();
  let fixtures;
  try {
    const roleResult = await admin.query(
      'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1',
      [runtimeRole]
    );
    assert.equal(roleResult.rowCount, 1, 'Create TEST_DATABASE_RUNTIME_ROLE before running this suite');
    assert.equal(roleResult.rows[0].rolsuper, false, 'Runtime role must not be SUPERUSER');
    assert.equal(roleResult.rows[0].rolbypassrls, false, 'Runtime role must be NOBYPASSRLS');

    const migrations = [
      '001_tenant_schema.sql',
      '002_tenant_row_level_security.sql',
      '003_tenant_auth_bootstrap_function.sql',
      '004_platform_payment_approval.sql'
    ];
    for (const file of migrations) {
      const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', file), 'utf8');
      await admin.query(sql);
    }

    const ownership = await admin.query(
      'SELECT c.relname, r.rolname AS owner ' +
      'FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner ' +
      "WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[])",
      [['organization_settings','organization_subscriptions','organization_memberships',
        'contacts','message_templates','messages','payment_submissions']]
    );
    assert.ok(ownership.rows.every(row => row.owner !== runtimeRole),
      'Runtime role must not own tenant tables; owners normally bypass RLS');

    await admin.query('GRANT USAGE ON SCHEMA public TO ' + quoteIdentifier(runtimeRole));
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON organization_settings, organization_subscriptions, organization_memberships, contacts, message_templates, messages, payment_submissions TO ' + quoteIdentifier(runtimeRole));
    await admin.query('GRANT EXECUTE ON FUNCTION app_is_org_member(uuid) TO ' + quoteIdentifier(runtimeRole));
    await admin.query('GRANT EXECUTE ON FUNCTION app_find_login_memberships(text) TO ' + quoteIdentifier(runtimeRole));

    const orgA = randomUUID();
    const orgB = randomUUID();
    const userA = 'rls-a-' + randomUUID();
    const userB = 'rls-b-' + randomUUID();
    const contactA = 'rls-contact-a-' + randomUUID();
    const contactB = 'rls-contact-b-' + randomUUID();
    const phoneA = '92300' + String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
    const phoneB = '92301' + String(Math.floor(Math.random() * 10000000)).padStart(7, '0');
    fixtures = { orgA, orgB, userA, userB, contactA, contactB };

    await admin.query('BEGIN');
    await admin.query('INSERT INTO organizations (id,name,slug) VALUES ($1,$2,$3),($4,$5,$6)',
      [orgA,'RLS Test A','rls-a-' + orgA,orgB,'RLS Test B','rls-b-' + orgB]);
    await admin.query('INSERT INTO app_users (id,name,username,password_hash) VALUES ($1,$2,$3,$4),($5,$6,$7,$8)',
      [userA,'RLS User A','rlsa' + orgA.slice(0,8),'test-hash',userB,'RLS User B','rlsb' + orgB.slice(0,8),'test-hash']);
    await admin.query('INSERT INTO organization_memberships (organization_id,user_id,role) VALUES ($1,$2,$3),($4,$5,$6)',
      [orgA,userA,'owner',orgB,userB,'owner']);
    await admin.query('INSERT INTO organization_settings (organization_id,settings) VALUES ($1,$2::jsonb),($3,$4::jsonb)',
      [orgA,'{"businessName":"A"}',orgB,'{"businessName":"B"}']);
    await admin.query('INSERT INTO organization_subscriptions (organization_id,plan,status,trial_started_at) VALUES ($1,$2,$3,NOW()),($4,$5,$6,NOW())',
      [orgA,'FREE','trial',orgB,'FREE','trial']);
    await admin.query('INSERT INTO contacts (id,organization_id,phone,name,consent) VALUES ($1,$2,$3,$4,TRUE),($5,$6,$7,$8,TRUE)',
      [contactA,orgA,phoneA,'Contact A',contactB,orgB,phoneB,'Contact B']);
    await admin.query('COMMIT');

    async function asTenant(orgId, userId, work) {
      await admin.query('BEGIN');
      try {
        await admin.query('SET LOCAL ROLE ' + quoteIdentifier(runtimeRole));
        await admin.query("SELECT set_config('app.organization_id',$1,true), set_config('app.user_id',$2,true)", [orgId,userId]);
        const result = await work(admin);
        await admin.query('ROLLBACK');
        return result;
      } catch (error) {
        await admin.query('ROLLBACK').catch(() => {});
        throw error;
      }
    }

    const visibleA = await asTenant(orgA,userA,async(client)=>{
      const { rows } = await client.query('SELECT id,organization_id FROM contacts ORDER BY id');
      return rows;
    });
    const visibleB = await asTenant(orgB,userB,async(client)=>{
      const { rows } = await client.query('SELECT id,organization_id FROM contacts ORDER BY id');
      return rows;
    });
    assert.deepEqual(visibleA.map(x=>x.id),[contactA]);
    assert.deepEqual(visibleB.map(x=>x.id),[contactB]);

    const crossWrite = await asTenant(orgA,userA,async(client)=>{
      await client.query('SAVEPOINT cross_tenant_insert');
      await assert.rejects(
        client.query('INSERT INTO contacts (id,organization_id,phone,name,consent) VALUES ($1,$2,$3,$4,TRUE)',
          ['rls-cross-' + randomUUID(),orgB,'923021234567','Cross tenant']),
        error => error.code === '42501'
      );
      await client.query('ROLLBACK TO SAVEPOINT cross_tenant_insert');
      await client.query('RELEASE SAVEPOINT cross_tenant_insert');
      const update = await client.query('UPDATE contacts SET name=$1 WHERE id=$2 RETURNING id',['hacked',contactB]);
      const deletion = await client.query('DELETE FROM contacts WHERE id=$1 RETURNING id',[contactB]);
      return { update:update.rowCount, deletion:deletion.rowCount };
    });
    assert.deepEqual(crossWrite,{update:0,deletion:0});

    const loginLookup = await asTenant(orgA,userA,async(client)=>{
      const { rows } = await client.query('SELECT organization_id FROM app_find_login_memberships($1)',
        ['rlsa' + orgA.slice(0,8)]);
      return rows;
    });
    assert.deepEqual(loginLookup.map(x=>x.organization_id),[orgA]);

    await admin.query('DELETE FROM organization_memberships WHERE organization_id=$1 AND user_id=$2',[orgA,userA]);
    const afterRevocation = await asTenant(orgA,userA,async(client)=>{
      const { rows } = await client.query('SELECT id FROM contacts');
      return rows;
    });
    assert.deepEqual(afterRevocation,[], 'Revoked membership must immediately lose tenant row visibility');

    const roleAfter = await admin.query(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=$1',[runtimeRole]
    );
    assert.equal(roleAfter.rows[0].rolsuper,false);
    assert.equal(roleAfter.rows[0].rolbypassrls,false);
  } finally {
    if (fixtures) {
      await admin.query('DELETE FROM organizations WHERE id = ANY($1::uuid[])',
        [[fixtures.orgA,fixtures.orgB]]).catch(()=>{});
      await admin.query('DELETE FROM app_users WHERE id = ANY($1::text[])',
        [[fixtures.userA,fixtures.userB]]).catch(()=>{});
    }
    await admin.end();
  }
});

function quoteIdentifier(value) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) throw new Error('Invalid PostgreSQL role identifier');
  return '"' + value.replace(/"/g,'""') + '"';
}
