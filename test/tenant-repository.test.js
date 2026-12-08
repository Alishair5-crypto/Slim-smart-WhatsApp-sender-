'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTenantRepository } = require('../tenant-repository');

const orgA = '00000000-0000-4000-8000-000000000001';
const orgB = '00000000-0000-4000-8000-000000000002';

function createPool() {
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
