'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhone, subscriptionAccess } = require('../tenant-business-api');

test('normalizes Pakistani mobile numbers to international format', () => {
  assert.equal(normalizePhone('03001234567'), '923001234567');
  assert.equal(normalizePhone('3001234567'), '923001234567');
  assert.equal(normalizePhone('+92 300 1234567'), '923001234567');
});

test('does not transform unrelated country prefixes', () => {
  assert.equal(normalizePhone('+1 202 555 0100'), '12025550100');
});

test('dashboard subscription access enforces the three-day free trial', () => {
  const now = Date.parse('2026-12-08T00:00:00Z');
  const active = subscriptionAccess({ plan: 'FREE', status: 'trial', trial_started_at: new Date(now).toISOString() }, now);
  assert.equal(active.allowed, true);
  assert.equal(active.limit, 50);
  assert.equal(active.daysLeft, 3);

  const expired = subscriptionAccess({ plan: 'FREE', status: 'trial', trial_started_at: new Date(now - 3 * 86400000).toISOString() }, now);
  assert.equal(expired.allowed, false);
  assert.equal(expired.error, 'subscription_expired');
});

test('paid plans expire at their stored expiry and Business has no daily quota', () => {
  const now = Date.parse('2026-12-08T00:00:00Z');
  const pro = subscriptionAccess({ plan: 'PRO', status: 'active', expires_at: new Date(now + 86400000).toISOString() }, now);
  assert.equal(pro.allowed, true);
  assert.equal(pro.limit, 800);

  const expired = subscriptionAccess({ plan: 'PRO', status: 'active', expires_at: new Date(now - 1).toISOString() }, now);
  assert.equal(expired.allowed, false);

  const business = subscriptionAccess({ plan: 'BUSINESS', status: 'active' }, now);
  assert.equal(business.allowed, true);
  assert.equal(business.limit, Infinity);
});
