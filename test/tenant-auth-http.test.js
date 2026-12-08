'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createTenantAuthHandlers, readCookie } = require('../tenant-auth-http');

const secret = 'tenant-http-test-secret-with-more-than-32-bytes';
const account = {
  id: 'u-owner-1', name: 'Shop Owner', username: 'owner_1', password_hash: 'stored-hash',
  active: true, organization_id: '00000000-0000-4000-8000-000000000001',
  organization_name: 'Chand Brands', role: 'owner'
};

function response() {
  return {
    headers: {},
    statusCode: 200,
    setHeader(name, value) { this.headers[name] = value; return this; },
    status(value) { this.statusCode = value; return this; },
    json(value) { this.body = value; return this; }
  };
}

function poolFor(rows = [account]) {
  const query = async (sql, params) => {
    if (sql.includes('app_consume_login_attempt')) return { rows: [{ attempts: 1, reset_at: new Date(Date.now()+900000).toISOString(), allowed: true }] };
    if (sql.includes('app_clear_login_attempts')) return { rows: [] };
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql) || sql.includes('set_config(')) return { rows: [] };
    if (sql.includes('app_find_login_memberships')) return { rows };
    if (sql.includes('SELECT u.id AS user_id')) {
      return { rows: rows.map(x => ({
        user_id: x.id, name: x.name, username: x.username,
        organization_id: x.organization_id, role: x.role
      })) };
    }
    throw new Error('Unexpected SQL in test');
  };
  return {
    query,
    async connect() {
      return {
        query,
        release() {}
      };
    }
  };
}

test('tenant login issues an isolated HttpOnly tenant cookie', async () => {
  const handlers = createTenantAuthHandlers({
    pool: poolFor(), secret, verifyPassword: (plain, hash) => plain === 'correct' && hash === 'stored-hash',
    secureCookies: true
  });
  const res = response();
  await handlers.login({ body: { username: 'owner_1', password: 'correct' } }, res);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.organization.name, 'Chand Brands');
  assert.match(res.headers['Set-Cookie'], /ss_tenant_session=/);
  assert.match(res.headers['Set-Cookie'], /HttpOnly/);
  assert.match(res.headers['Set-Cookie'], /Secure/);
  assert.match(res.headers['Set-Cookie'], /SameSite=Strict/);
});

test('tenant login rejects incorrect password without issuing a cookie', async () => {
  const handlers = createTenantAuthHandlers({
    pool: poolFor(), secret, verifyPassword: () => false
  });
  const res = response();
  await handlers.login({ body: { username: 'owner_1', password: 'wrong' } }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.headers['Set-Cookie'], undefined);
});

test('tenant session endpoint revalidates membership and logout clears cookie', async () => {
  const handlers = createTenantAuthHandlers({
    pool: poolFor(), secret, verifyPassword: () => true
  });
  const loginRes = response();
  await handlers.login({ body: { username: 'owner_1', password: 'correct' } }, loginRes);
  const token = readCookie(loginRes.headers['Set-Cookie'], 'ss_tenant_session');
  const meRes = response();
  await handlers.me({ headers: { cookie: 'ss_tenant_session=' + token } }, meRes);
  assert.equal(meRes.body.user.role, 'owner');
  const logoutRes = response();
  handlers.logout({}, logoutRes);
  assert.match(logoutRes.headers['Set-Cookie'], /Max-Age=0/);
});

test('multi-workspace account is not silently assigned to an arbitrary organization', async () => {
  const handlers = createTenantAuthHandlers({
    pool: poolFor([account, { ...account, organization_id: '00000000-0000-4000-8000-000000000002' }]),
    secret, verifyPassword: () => true
  });
  const res = response();
  await handlers.login({ body: { username: 'owner_1', password: 'correct' } }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.headers['Set-Cookie'], undefined);
});
