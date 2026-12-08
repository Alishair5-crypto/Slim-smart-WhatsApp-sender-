'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhone } = require('../tenant-business-api');

test('normalizes Pakistani mobile numbers to international format', () => {
  assert.equal(normalizePhone('03001234567'), '923001234567');
  assert.equal(normalizePhone('3001234567'), '923001234567');
  assert.equal(normalizePhone('+92 300 1234567'), '923001234567');
});

test('does not transform unrelated country prefixes', () => {
  assert.equal(normalizePhone('+1 202 555 0100'), '12025550100');
});
