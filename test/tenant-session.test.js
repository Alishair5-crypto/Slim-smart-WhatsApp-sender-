'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { issueTenantSession, verifyTenantSession, resolveTenantSession } = require('../tenant-session');

const secret = 'unit-test-session-secret-with-at-least-32-bytes';
const identity = {
  userId: 'u-user-1',
  organizationId: '00000000-0000-4000-8000-000000000001',
  role: 'owner'
};

test('tenant session signs and verifies the organization and role claims', () => {
  const token = issueTenantSession(identity, secret, 1_000_000);
  assert.deepEqual(verifyTenantSession(token, secret, 1_000_001), {
    userId: identity.userId,
    organizationId: identity.organizationId,
    role: 'owner',
    expiresAt: 1_000_000 + 8 * 60 * 60 * 1000
  });
});

test('tenant session rejects tampering, wrong secret, expired and malformed claims', () => {
  const token = issueTenantSession(identity, secret, 1_000_000);
  assert.equal(verifyTenantSession(token + 'x', secret, 1_000_001), null);
  assert.equal(verifyTenantSession(token, secret + '-wrong', 1_000_001), null);
  assert.equal(verifyTenantSession(token, secret, 1_000_000 + 8 * 60 * 60 * 1000), null);
  assert.equal(verifyTenantSession('not-a-token', secret), null);
  assert.throws(() => issueTenantSession({ ...identity, role: 'superadmin' }, secret));
  assert.throws(() => issueTenantSession(identity, 'short'));
});

test('session resolution rechecks active membership in PostgreSQL', async () => {
  const token = issueTenantSession(identity, secret, 1_000_000);
  const calls = [];
  const pool = { async connect() {
    return {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('SELECT u.id AS user_id')) {
          return { rows: [{ user_id: identity.userId, name: 'Owner', username: 'owner_1', organization_id: identity.organizationId, role: 'owner' }] };
        }
        return { rows: [] };
      },
      release() { calls.push({ sql: 'RELEASE' }); }
    };
  }};
  const result = await resolveTenantSession(pool, token, secret, 1_000_001);
  assert.equal(result.organizationId, identity.organizationId);
  assert.equal(result.role, 'owner');
  assert.equal(calls[0].sql, 'BEGIN');
  assert.deepEqual(calls[1].params, [identity.organizationId, identity.userId]);
  assert.deepEqual(calls[2].params, [identity.userId, identity.organizationId, 'owner']);
  assert.equal(calls[3].sql, 'COMMIT');
  const disabledPool = { async connect() { return { async query() { return { rows: [] }; }, release() {} }; } };
  assert.equal(await resolveTenantSession(disabledPool, token, secret, 1_000_001), null);
});
