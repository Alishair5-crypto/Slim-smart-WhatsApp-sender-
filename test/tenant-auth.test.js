'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrganizationAndOwner, findTenantLogin, normalizeUsername } = require('../tenant-auth');

function fakePool({ failAt } = {}) {
  const calls = [];
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (failAt && sql.startsWith(failAt)) { const e = new Error('database failure'); e.code = 'XX000'; throw e; }
      if (sql.includes('RETURNING id, name, slug')) return { rows: [{ id: params[0], name: params[1], slug: params[2] }] };
      if (sql.includes('RETURNING id, name, username, active')) return { rows: [{ id: params[0], name: params[1], username: params[2], active: true }] };
      return { rows: [] };
    },
    release() { calls.push({ sql: 'RELEASE' }); }
  };
  return { calls, pool: { async connect() { return client; }, async query(sql, params) { calls.push({ sql, params }); return { rows: [] }; } } };
}

test('organization and owner are created in one transaction', async () => {
  const { pool, calls } = fakePool();
  const result = await createOrganizationAndOwner(pool, {
    organizationName: 'Chand Brands', ownerName: 'Shop Owner', username: 'owner_1', passwordHash: 'salt:hash'
  });
  assert.equal(result.role, 'owner');
  assert.equal(calls[0].sql, 'BEGIN');
  assert.equal(calls.at(-2).sql, 'COMMIT');
  assert.equal(calls.at(-1).sql, 'RELEASE');
  assert.equal(calls.filter(x => x.sql.startsWith('INSERT INTO')).length, 5);
});

test('failed bootstrap rolls back and releases connection', async () => {
  const { pool, calls } = fakePool({ failAt: 'INSERT INTO organization_memberships' });
  await assert.rejects(() => createOrganizationAndOwner(pool, {
    organizationName: 'Chand Brands', ownerName: 'Shop Owner', username: 'owner_1', passwordHash: 'salt:hash'
  }));
  assert.ok(calls.some(x => x.sql === 'ROLLBACK'));
  assert.equal(calls.at(-1).sql, 'RELEASE');
});

test('login lookup is parameterized and rejects invalid usernames', async () => {
  const { pool, calls } = fakePool();
  await findTenantLogin(pool, 'Owner_1');
  assert.equal(calls[0].params[0], 'owner_1');
  assert.match(calls[0].sql, /app_find_login_memberships/);
  await assert.rejects(() => findTenantLogin(pool, 'x; DROP TABLE app_users'));
  assert.throws(() => normalizeUsername('ab'));
});
