'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { requireTenantContext, withOrganizationTransaction, TenantContextError } = require('../tenant-context');

const context = {
  organizationId: '00000000-0000-4000-8000-000000000001',
  userId: 'user-1'
};

test('tenant context rejects missing or malformed organization identity', () => {
  assert.throws(() => requireTenantContext({ userId: 'user-1' }), TenantContextError);
  assert.throws(() => requireTenantContext({ organizationId: 'not-a-uuid', userId: 'user-1' }), TenantContextError);
  assert.throws(() => requireTenantContext({ organizationId: context.organizationId }), error => error.status === 401);
});

test('transaction sets tenant identity before work and commits before releasing', async () => {
  const calls = [];
  const client = {
    async query(sql, params) { calls.push({ sql, params }); return { rows: [] }; },
    release() { calls.push({ release: true }); }
  };
  const pool = { async connect() { return client; } };
  const value = await withOrganizationTransaction(pool, context, async tx => {
    calls.push({ work: true });
    return 42;
  });
  assert.equal(value, 42);
  assert.equal(calls[0].sql, 'BEGIN');
  assert.match(calls[1].sql, /set_config\('app.organization_id'/);
  assert.deepEqual(calls[1].params, [context.organizationId, context.userId]);
  assert.deepEqual(calls[2], { work: true });
  assert.equal(calls[3].sql, 'COMMIT');
  assert.deepEqual(calls[4], { release: true });
});

test('transaction rolls back and releases the pooled connection after failure', async () => {
  const calls = [];
  const client = {
    async query(sql) { calls.push(sql); return { rows: [] }; },
    release() { calls.push('RELEASE'); }
  };
  const pool = { async connect() { return client; } };
  await assert.rejects(
    withOrganizationTransaction(pool, context, async () => { throw new Error('forced failure'); }),
    /forced failure/
  );
  assert.deepEqual(calls, ['BEGIN', 'SELECT set_config(\'app.organization_id\', $1, true), set_config(\'app.user_id\', $2, true)', 'ROLLBACK', 'RELEASE']);
});
