'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTenantProvisioningHandlers } = require('../tenant-provisioning-http');

const token = 'staging-bootstrap-token-with-at-least-32-bytes';
const hash = 'a'.repeat(32) + ':' + 'b'.repeat(128);
const env = {
  STAGING_BOOTSTRAP_ENABLED: 'true',
  STAGING_BOOTSTRAP_TOKEN: token,
  STAGING_VERCEL_PROJECT_ID: 'prj_staging_only',
  VERCEL_PROJECT_ID: 'prj_staging_only'
};

function response() {
  return {
    statusCode: 200,
    headers: {},
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; }
  };
}

function request(body, suppliedToken = token) {
  return {
    body,
    headers: { 'x-staging-bootstrap-token': suppliedToken },
    get(name) { return this.headers[name.toLowerCase()]; }
  };
}

function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('bootstrap_tenant')) return { rows: [{
        organization_id: '00000000-0000-4000-8000-000000000001',
        organization_name: params[0], organization_slug: 'test-tenant',
        owner_user_id: 'u-owner', username: params[1],
        subscription_plan: params[3], subscription_status: params[3] === 'FREE' ? 'trial' : 'pending_payment'
      }] };
      if (sql.includes('bootstrap_platform_admin')) return { rows: [{
        organization_id: '00000000-0000-4000-8000-000000000002',
        organization_name: 'Slim Smart Platform Operations',
        owner_user_id: 'u-admin', username: params[0], role: 'owner'
      }] };
      return { rows: [] };
    }
  };
}

test('provisioning is disabled unless staging project and explicit feature flag match', async () => {
  const pool = fakePool();
  const handlers = createTenantProvisioningHandlers({
    pool, hashPassword: () => hash,
    env: { ...env, VERCEL_PROJECT_ID: 'prj_hEaC9LVANYu9wvd3wYdN2ufbibr4' }
  });
  const res = response();
  handlers.bootstrapTenant[0](request({}), res, () => assert.fail('must not continue'));
  assert.equal(res.statusCode, 404);
  assert.equal(pool.calls.length, 0);
});

test('tenant bootstrap requires the staging application token and delegates to SQL function', async () => {
  const pool = fakePool();
  let hashed = false;
  const handlers = createTenantProvisioningHandlers({
    pool, hashPassword: value => { hashed = value === 'TestOwnerA123!'; return hash; }, env
  });
  const denied = response();
  handlers.bootstrapTenant[0](request({}, 'wrong-token'), denied, () => assert.fail('must not continue'));
  assert.equal(denied.statusCode, 401);

  const req = request({
    orgName: 'TestOrgA', ownerUsername: 'test-owner-a',
    ownerPassword: 'TestOwnerA123!', plan: 'FREE'
  });
  const res = response();
  await new Promise(resolve => handlers.bootstrapTenant[0](req, res, resolve));
  await handlers.bootstrapTenant[1](req, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.owner.username, 'test-owner-a');
  assert.equal(hashed, true);
  assert.match(pool.calls[0].sql, /public\.bootstrap_tenant/);
  assert.equal(pool.calls[0].params[2], hash);
  assert.equal(pool.calls[0].params.includes('TestOwnerA123!'), false);
});

test('platform admin bootstrap uses the separate controlled SQL function', async () => {
  const pool = fakePool();
  const handlers = createTenantProvisioningHandlers({ pool, hashPassword: () => hash, env });
  const req = request({ username: 'admin-staging', password: 'AdminTest123!' });
  const res = response();
  await new Promise(resolve => handlers.createPlatformAdmin[0](req, res, resolve));
  await handlers.createPlatformAdmin[1](req, res);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.admin.username, 'admin-staging');
  assert.equal(res.body.admin.role, 'platform_admin');
  assert.match(pool.calls[0].sql, /public\.bootstrap_platform_admin/);
});

test('weak provisioning passwords are rejected before reaching PostgreSQL', async () => {
  const pool = fakePool();
  const handlers = createTenantProvisioningHandlers({ pool, hashPassword: () => hash, env });
  const req = request({ orgName: 'TestOrg', ownerUsername: 'test-owner', ownerPassword: 'weak', plan: 'FREE' });
  const res = response();
  await new Promise(resolve => handlers.bootstrapTenant[0](req, res, resolve));
  await handlers.bootstrapTenant[1](req, res);
  assert.equal(res.statusCode, 400);
  assert.equal(pool.calls.length, 0);
});
