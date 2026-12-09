'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTenantRepository } = require('../tenant-repository');

const orgA = '00000000-0000-4000-8000-000000000001';
const orgB = '00000000-0000-4000-8000-000000000002';

function createPool({ usageCount = 0 } = {}) {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('SELECT id, phone, name, city, offer, consent, created_at FROM contacts')) {
        return { rows: [{ id: 'contact-' + params[0], phone: '923001234567', name: 'Tenant ' + params[0] }] };
      }
      if (sql.includes('INSERT INTO contacts')) {
        return { rows: [{ id: params[0], phone: params[2], name: params[3] }] };
      }
      if (sql.includes('INSERT INTO messages')) {
        return { rows: [{ id: params[0], phone: params[4], body: params[5], status: 'prepared' }] };
      }
      if (sql.includes('SELECT s.plan, s.status, s.trial_started_at')) return { rows: [{ plan: 'FREE', status: 'trial', trial_started_at: new Date(), expires_at: null, daily_message_limit: 50, max_active_users: 1, entitlement_active: true }] };
      if (sql.includes('COUNT(*)::int AS count')) return { rows: [{ count: usageCount }] };
      if (sql.includes('UPDATE messages SET status')) return { rows: [{ id: params[1], status: 'opened', message_date: params[2] }] };
      if (sql.includes('DELETE FROM contacts')) return { rowCount: 1, rows: [] };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  return { calls, pool: { async connect() { return client; } } };
}

test('contact reads remain bound to each authenticated organization transaction', async () => {
  const { pool, calls } = createPool();
  const repository = createTenantRepository(pool);
  const a = await repository.listContacts({ organizationId: orgA, userId: 'user-a' });
  const b = await repository.listContacts({ organizationId: orgB, userId: 'user-b' });
  assert.equal(a[0].id, 'contact-' + orgA);
  assert.equal(b[0].id, 'contact-' + orgB);
  const selects = calls.filter(x => x.sql.includes('FROM contacts WHERE organization_id'));
  assert.deepEqual(selects.map(x => x.params[0]), [orgA, orgB]);
  const contexts = calls.filter(x => x.sql.includes("set_config('app.organization_id'"));
  assert.deepEqual(contexts.map(x => x.params), [[orgA, 'user-a'], [orgB, 'user-b']]);
});

test('contact writes always use the authenticated organization, not a request field', async () => {
  const { pool, calls } = createPool();
  const repository = createTenantRepository(pool);
  await repository.upsertContact(
    { organizationId: orgA, userId: 'user-a' },
    { id: 'c-1', organizationId: orgB, phone: '923001234567', name: 'A', consent: true }
  );
  const insert = calls.find(x => x.sql.includes('INSERT INTO contacts'));
  assert.equal(insert.params[1], orgA);
  assert.notEqual(insert.params[1], orgB);
});

test('message writes bind the authenticated organization and use prepared status', async () => {
  const { pool, calls } = createPool();
  const repository = createTenantRepository(pool);
  await repository.createMessage(
    { organizationId: orgB, userId: 'user-b' },
    { id: 'm-1', phone: '923001234567', body: 'Hello', messageDate: '2026-12-08' }
  );
  const insert = calls.find(x => x.sql.includes('INSERT INTO messages'));
  assert.equal(insert.params[1], orgB);
  assert.match(insert.sql, /'prepared'/);
});

test('cross-tenant delete cannot target another organization row', async () => {
  const { pool, calls } = createPool();
  const repository = createTenantRepository(pool);
  await repository.deleteContact({ organizationId: orgA, userId: 'user-a' }, 'foreign-contact');
  const deletion = calls.find(x => x.sql.includes('DELETE FROM contacts'));
  assert.deepEqual(deletion.params, [orgA, 'foreign-contact']);
});


test('message confirmation locks subscription and enforces daily quota', async () => {
  const { pool, calls } = createPool({ usageCount: 0 });
  const repository = createTenantRepository(pool);
  const result = await repository.confirmMessage(
    { organizationId: orgA, userId: 'user-a' }, 'm-1', '2026-12-08'
  );
  assert.equal(result.message.status, 'opened');
  const lock = calls.find(x => x.sql.includes('organization_subscriptions') && x.sql.includes('FOR UPDATE'));
  assert.deepEqual(lock.params, [orgA]);
  const count = calls.find(x => x.sql.includes('COUNT(*)::int'));
  assert.deepEqual(count.params, [orgA, '2026-12-08']);
});

test('message confirmation refuses confirmation when daily quota is exhausted', async () => {
  const { pool, calls } = createPool({ usageCount: 50 });
  const repository = createTenantRepository(pool);
  const result = await repository.confirmMessage(
    { organizationId: orgA, userId: 'user-a' }, 'm-2', '2026-12-08'
  );
  assert.equal(result.error, 'daily_limit');
  assert.equal(calls.some(x => x.sql.includes('UPDATE messages SET status')), false);
});

test('active Business entitlement enforces the three-active-user ceiling', async () => {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('SELECT s.plan, s.status, e.max_active_users')) {
        return { rows: [{ plan: 'BUSINESS', status: 'active', max_active_users: 3, entitlement_active: true }] };
      }
      if (sql.includes('COUNT(*)::int AS count')) return { rows: [{ count: 3 }] };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  const pool = { async connect() { return client; } };
  const repository = createTenantRepository(pool);
  await assert.rejects(
    () => repository.createUser({ organizationId: orgA, userId: 'owner-a' }, {
      id: 'u-over-limit', name: 'Extra User', username: 'extra-user',
      passwordHash: 'a'.repeat(32) + ':' + 'b'.repeat(128)
    }),
    error => error.code === 'USER_LIMIT_REACHED'
  );
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO app_users')), false);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO organization_memberships')), false);
});

test('Business team-member creation calls the controlled database function, not direct INSERTs', async () => {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('SELECT s.plan, s.status, e.max_active_users')) {
        return { rows: [{ plan: 'BUSINESS', status: 'active', max_active_users: 3, entitlement_active: true }] };
      }
      if (sql.includes('COUNT(*)::int AS count')) return { rows: [{ count: 2 }] };
      if (sql.includes('public.app_add_tenant_user')) {
        return { rows: [{ id: params[1], name: params[2], username: params[3], role: 'user', active: true }] };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  const repository = createTenantRepository({ async connect() { return client; } });
  const user = await repository.createUser({ organizationId: orgA, userId: 'owner-a' }, {
    id: 'u-new-user', name: 'New User', username: 'new-user',
    passwordHash: 'a'.repeat(32) + ':' + 'b'.repeat(128)
  });
  assert.equal(user.username, 'new-user');
  assert.ok(calls.some(call => call.sql.includes('public.app_add_tenant_user')));
  assert.equal(calls.some(call => /INSERT INTO (app_users|organization_memberships)/i.test(call.sql)), false);
});

test('tenant-member removal calls the controlled database function', async () => {
  const calls = [];
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql.includes('public.app_remove_tenant_user')) return { rows: [{ removed: true }] };
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  const repository = createTenantRepository({ async connect() { return client; } });
  const removed = await repository.deleteUser({ organizationId: orgA, userId: 'owner-a' }, 'u-member');
  assert.equal(removed, true);
  assert.ok(calls.some(call => call.sql.includes('public.app_remove_tenant_user')));
  assert.equal(calls.some(call => /^\s*DELETE FROM organization_memberships/i.test(call.sql)), false);
});
