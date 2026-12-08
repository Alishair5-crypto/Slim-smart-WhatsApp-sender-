'use strict';

// Destructive only to a dedicated disposable database. Uses a separate NOBYPASSRLS
// runtime login; the migration/fixture connection is never used for tenant queries.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');
const { randomUUID } = require('node:crypto');

const adminUrl = process.env.TEST_DATABASE_URL || '';
const runtimeUrl = process.env.TEST_DATABASE_RUNTIME_URL || '';
const runtimeRole = process.env.TEST_DATABASE_RUNTIME_ROLE || '';
const confirmation = process.env.TEST_DATABASE_CONFIRM || '';
const enabled = Boolean(adminUrl && runtimeUrl && runtimeRole &&
  confirmation === 'I_UNDERSTAND_THIS_IS_A_DISPOSABLE_TEST_DATABASE');

test('real PostgreSQL two-tenant RLS, payment approval and distributed throttling', { skip: !enabled }, async () => {
  assert.notEqual(adminUrl, process.env.DATABASE_URL || '', 'TEST_DATABASE_URL must not equal DATABASE_URL');
  assert.notEqual(runtimeUrl, process.env.DATABASE_URL || '', 'Runtime test URL must not equal DATABASE_URL');
  const adminParsed = new URL(adminUrl);
  const runtimeParsed = new URL(runtimeUrl);
  assert.doesNotMatch(adminParsed.hostname, /cold-snow-88686129/i, 'Refusing known production Neon host');
  assert.match(decodeURIComponent(adminParsed.pathname.slice(1)), /test|sandbox|ci/i, 'Database name must contain test, sandbox, or ci');
  assert.equal(runtimeParsed.hostname, adminParsed.hostname, 'Admin and runtime URLs must target the same disposable host');
  assert.equal(runtimeParsed.pathname, adminParsed.pathname, 'Admin and runtime URLs must target the same disposable database');

  const ssl = process.env.TEST_DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false };
  const admin = new Client({ connectionString: adminUrl, ssl, connectionTimeoutMillis: 15000 });
  const runtime = new Client({ connectionString: runtimeUrl, ssl, connectionTimeoutMillis: 15000 });
  await admin.connect();
  await runtime.connect();
  let fixtures;
  try {
    const roleResult = await admin.query(
      'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1', [runtimeRole]
    );
    assert.equal(roleResult.rowCount, 1, 'Runtime role must exist');
    assert.equal(roleResult.rows[0].rolsuper, false, 'Runtime role must not be SUPERUSER');
    assert.equal(roleResult.rows[0].rolbypassrls, false, 'Runtime role must be NOBYPASSRLS');
    const connectedRole = await runtime.query('SELECT current_user AS role, current_database() AS database');
    assert.equal(connectedRole.rows[0].role, runtimeRole, 'Runtime URL must authenticate as the declared restricted role');
    assert.match(connectedRole.rows[0].database, /test|sandbox|ci/i);

    for (const file of [
      '001_tenant_schema.sql','002_tenant_row_level_security.sql',
      '003_tenant_auth_bootstrap_function.sql','004_platform_payment_approval.sql',
      '005_distributed_login_rate_limit.sql'
    ]) {
      await admin.query(fs.readFileSync(path.join(__dirname, '..', 'migrations', file), 'utf8'));
    }

    const tableNames = ['organization_settings','organization_subscriptions','organization_memberships',
      'contacts','message_templates','messages','payment_submissions'];
    const ownership = await admin.query(
      'SELECT c.relname, r.rolname AS owner FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner ' +
      "WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1::text[])", [tableNames]
    );
    assert.equal(ownership.rowCount, tableNames.length);
    assert.ok(ownership.rows.every(row => row.owner !== runtimeRole), 'Runtime role must not own tenant tables');

    const role = quoteIdentifier(runtimeRole);
    await admin.query('GRANT USAGE ON SCHEMA public TO ' + role);
    await admin.query('GRANT SELECT, INSERT, UPDATE, DELETE ON public.organization_settings, public.organization_subscriptions, public.organization_memberships, public.contacts, public.message_templates, public.messages, public.payment_submissions, public.app_users, public.organizations TO ' + role);
    await admin.query('GRANT EXECUTE ON FUNCTION public.app_is_org_member(uuid), public.app_find_login_memberships(text), public.app_platform_list_pending_payments(text), public.app_platform_decide_payment(text,text,text,text), public.app_platform_payment_audit(text,text), public.app_platform_payment_screenshot(text,text), public.app_consume_login_attempt(text,integer,integer), public.app_clear_login_attempts(text) TO ' + role);

    const orgA=randomUUID(), orgB=randomUUID();
    const userA='rls-a-'+randomUUID(), userB='rls-b-'+randomUUID();
    const contactA='rls-contact-a-'+randomUUID(), contactB='rls-contact-b-'+randomUUID();
    const paymentA='rls-payment-a-'+randomUUID(), paymentB='rls-payment-b-'+randomUUID();
    const phoneA='92300'+String(Math.floor(Math.random()*10000000)).padStart(7,'0');
    const phoneB='92301'+String(Math.floor(Math.random()*10000000)).padStart(7,'0');
    fixtures={orgA,orgB,userA,userB};
    await admin.query('BEGIN');
    await admin.query('INSERT INTO organizations (id,name,slug) VALUES ($1,$2,$3),($4,$5,$6)',
      [orgA,'RLS Test A','rls-a-'+orgA,orgB,'RLS Test B','rls-b-'+orgB]);
    await admin.query('INSERT INTO app_users (id,name,username,password_hash) VALUES ($1,$2,$3,$4),($5,$6,$7,$8)',
      [userA,'RLS User A','rlsa'+orgA.slice(0,8),'test-hash',userB,'RLS User B','rlsb'+orgB.slice(0,8),'test-hash']);
    await admin.query('INSERT INTO organization_memberships (organization_id,user_id,role) VALUES ($1,$2,$3),($4,$5,$6)',
      [orgA,userA,'owner',orgB,userB,'owner']);
    await admin.query('INSERT INTO organization_settings (organization_id,settings) VALUES ($1,$2::jsonb),($3,$4::jsonb)',
      [orgA,'{"businessName":"A"}',orgB,'{"businessName":"B"}']);
    await admin.query('INSERT INTO organization_subscriptions (organization_id,plan,status,trial_started_at) VALUES ($1,$2,$3,NOW()),($4,$5,$6,NOW())',
      [orgA,'FREE','trial',orgB,'FREE','trial']);
    await admin.query('INSERT INTO contacts (id,organization_id,phone,name,consent) VALUES ($1,$2,$3,$4,TRUE),($5,$6,$7,$8,TRUE)',
      [contactA,orgA,phoneA,'Contact A',contactB,orgB,phoneB,'Contact B']);
    await admin.query('INSERT INTO platform_admins (user_id,enabled) VALUES ($1,TRUE),($2,TRUE)',[userA,userB]);
    await admin.query("INSERT INTO payment_submissions (id,organization_id,user_id,plan,amount_pkr,screenshot_data,status) VALUES ($1,$2,$3,'PRO',7000,'data:image/png;base64,aGVsbG8=','pending'),($4,$5,$6,'BUSINESS',10000,'data:image/png;base64,aGVsbG8=','pending')",
      [paymentA,orgA,userA,paymentB,orgA,userA]);
    await admin.query('COMMIT');

    async function asTenant(orgId,userId,work) {
      await runtime.query('BEGIN');
      try {
        await runtime.query("SELECT set_config('app.organization_id',$1,true), set_config('app.user_id',$2,true)",[orgId,userId]);
        const result=await work(runtime);
        await runtime.query('ROLLBACK');
        return result;
      } catch(error) {
        await runtime.query('ROLLBACK').catch(()=>{});
        throw error;
      }
    }

    const visibleA=await asTenant(orgA,userA,async client=>(await client.query('SELECT id FROM contacts ORDER BY id')).rows);
    const visibleB=await asTenant(orgB,userB,async client=>(await client.query('SELECT id FROM contacts ORDER BY id')).rows);
    assert.deepEqual(visibleA.map(x=>x.id),[contactA]);
    assert.deepEqual(visibleB.map(x=>x.id),[contactB]);

    const crossWrite=await asTenant(orgA,userA,async client=>{
      await client.query('SAVEPOINT cross_tenant_insert');
      await assert.rejects(client.query(
        'INSERT INTO contacts (id,organization_id,phone,name,consent) VALUES ($1,$2,$3,$4,TRUE)',
        ['cross-'+randomUUID(),orgB,'923021234567','Cross tenant']),e=>e.code==='42501');
      await client.query('ROLLBACK TO SAVEPOINT cross_tenant_insert');
      await client.query('RELEASE SAVEPOINT cross_tenant_insert');
      const update=await client.query('UPDATE contacts SET name=$1 WHERE id=$2 RETURNING id',['hacked',contactB]);
      const deletion=await client.query('DELETE FROM contacts WHERE id=$1 RETURNING id',[contactB]);
      return {update:update.rowCount,deletion:deletion.rowCount};
    });
    assert.deepEqual(crossWrite,{update:0,deletion:0});

    const loginLookup=await asTenant(orgA,userA,async client=>(await client.query(
      'SELECT organization_id FROM public.app_find_login_memberships($1)',['rlsa'+orgA.slice(0,8)])).rows);
    assert.deepEqual(loginLookup.map(x=>x.organization_id),[orgA]);

    await assert.rejects(asTenant(orgA,userA,async client=>client.query(
      'SELECT * FROM public.app_platform_decide_payment($1,$2,$3,$4)',[userA,paymentA,'approved',null]
    )),e=>e.code==='42501','Payment submitter must not approve their own payment');

    const approved=await asTenant(orgB,userB,async client=>(await client.query(
      'SELECT * FROM public.app_platform_decide_payment($1,$2,$3,$4)',[userB,paymentA,'approved',null])).rows[0]);
    assert.equal(approved.status,'approved');
    const audit=await asTenant(orgB,userB,async client=>(await client.query(
      'SELECT * FROM public.app_platform_payment_audit($1,$2)',[userB,paymentA])).rows);
    assert.equal(audit.length,1);
    assert.equal(audit[0].actor_user_id,userB);

    const rejected=await asTenant(orgB,userB,async client=>(await client.query(
      'SELECT * FROM public.app_platform_decide_payment($1,$2,$3,$4)',[userB,paymentB,'rejected','Receipt amount not clear'])).rows[0]);
    assert.equal(rejected.status,'rejected');

    const rateKey='a'.repeat(64);
    const attempt1=await runtime.query('SELECT * FROM public.app_consume_login_attempt($1,900,2)',[rateKey]);
    const attempt2=await runtime.query('SELECT * FROM public.app_consume_login_attempt($1,900,2)',[rateKey]);
    const attempt3=await runtime.query('SELECT * FROM public.app_consume_login_attempt($1,900,2)',[rateKey]);
    assert.equal(attempt1.rows[0].allowed,true);
    assert.equal(attempt2.rows[0].allowed,true);
    assert.equal(attempt3.rows[0].allowed,false);
    await runtime.query('SELECT public.app_clear_login_attempts($1)',[rateKey]);

    await admin.query('DELETE FROM organization_memberships WHERE organization_id=$1 AND user_id=$2',[orgA,userA]);
    const afterRevocation=await asTenant(orgA,userA,async client=>(await client.query('SELECT id FROM contacts')).rows);
    assert.deepEqual(afterRevocation,[],'Revoked membership must immediately lose tenant row visibility');
  } finally {
    if(fixtures) {
      await admin.query('DELETE FROM organizations WHERE id=ANY($1::uuid[])',[[fixtures.orgA,fixtures.orgB]]).catch(()=>{});
      await admin.query('DELETE FROM app_users WHERE id=ANY($1::text[])',[[fixtures.userA,fixtures.userB]]).catch(()=>{});
    }
    await runtime.end();
    await admin.end();
  }
});

function quoteIdentifier(value) {
  if(!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) throw new Error('Invalid PostgreSQL role identifier');
  return '"'+value.replace(/"/g,'""')+'"';
}
