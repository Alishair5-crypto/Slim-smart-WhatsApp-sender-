'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  bootstrapTenant, bootstrapPlatformAdmin, createOrganizationAndOwner,
  findTenantLogin, normalizeUsername
} = require('../tenant-auth');

const passwordHash = 'a'.repeat(32) + ':' + 'b'.repeat(128);

function fakePool(rows = []) {
  const calls = [];
  return {
    calls,
    pool: {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('bootstrap_tenant')) return { rows: [{
          organization_id: '00000000-0000-4000-8000-000000000001',
          organization_name: params[0],
          organization_slug: 'tenant-12345678',
          owner_user_id: 'u-owner-1',
          username: params[1],
          subscription_plan: params[3],
          subscription_status: params[3] === 'FREE' ? 'trial' : 'pending_payment'
        }] };
        if (sql.includes('bootstrap_platform_admin')) return { rows: [{
          organization_id: '00000000-0000-4000-8000-000000000002',
          organization_name: 'Slim Smart Platform Operations',
          owner_user_id: 'u-admin-1',
          username: params[0],
          role: 'owner'
        }] };
        if (sql.includes('app_find_login_memberships')) return { rows };
        return { rows: [] };
      }
    }
  };
}

test('tenant bootstrap delegates all organization/user writes to the SECURITY DEFINER function', async () => {
  const { pool, calls } = fakePool();
  const result = await bootstrapTenant(pool, {
    organizationName: 'Test Org A', username: 'Test_Owner_A',
    passwordHash, plan: 'FREE'
  });
  assert.equal(result.organization.name, 'Test Org A');
  assert.equal(result.user.username, 'test_owner_a');
  assert.equal(result.subscription.status, 'trial');
  assert.match(calls[0].sql, /public\.bootstrap_tenant/);
  assert.deepEqual(calls[0].params, ['Test Org A', 'test_owner_a', passwordHash, 'FREE']);
  assert.equal(calls.filter(x => /INSERT INTO/i.test(x.sql)).length, 0);
});

test('paid tenant provisioning remains pending payment approval', async () => {
  const { pool } = fakePool();
  const result = await bootstrapTenant(pool, {
    organizationName: 'Test Org B', username: 'test_owner_b',
    passwordHash, plan: 'BUSINESS'
  });
  assert.equal(result.subscription.status, 'pending_payment');
});

test('legacy service name also uses the controlled database function', async () => {
  const { pool, calls } = fakePool();
  const result = await createOrganizationAndOwner(pool, {
    organizationName: 'Chand Brands', ownerName: 'Shop Owner',
    username: 'owner_1', passwordHash
  });
  assert.equal(result.user.username, 'owner_1');
  assert.match(calls[0].sql, /public\.bootstrap_tenant/);
});

test('platform admin bootstrap uses the dedicated controlled function', async () => {
  const { pool, calls } = fakePool();
  const result = await bootstrapPlatformAdmin(pool, { username: 'admin-staging', passwordHash });
  assert.equal(result.user.username, 'admin-staging');
  assert.equal(result.role, 'owner');
  assert.match(calls[0].sql, /public\.bootstrap_platform_admin/);
});

test('password hash, plan and username validation reject unsafe inputs', async () => {
  const { pool } = fakePool();
  await assert.rejects(() => bootstrapTenant(pool, {
    organizationName: 'Test Org', username: 'owner_1', passwordHash: 'plaintext', plan: 'FREE'
  }), { status: 400 });
  await assert.rejects(() => bootstrapTenant(pool, {
    organizationName: 'Test Org', username: 'owner_1', passwordHash, plan: 'UNLIMITED'
  }), { status: 400 });
  await assert.rejects(() => bootstrapTenant(pool, {
    organizationName: 'Test Org', username: 'x; DROP TABLE app_users', passwordHash, plan: 'FREE'
  }), { status: 400 });
});

test('login lookup is parameterized and rejects invalid usernames', async () => {
  const { pool, calls } = fakePool();
  await findTenantLogin(pool, 'Owner_1');
  assert.equal(calls[0].params[0], 'owner_1');
  assert.match(calls[0].sql, /app_find_login_memberships/);
  await assert.rejects(() => findTenantLogin(pool, 'x; DROP TABLE app_users'));
  assert.throws(() => normalizeUsername('ab'));
});
