'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const file of [
  'server.js',
  'tenant-auth-http.js',
  'tenant-business-api.js',
  'tenant-repository.js',
  'public/app.js',
  'public/tenant-dashboard.js'
]) {
  test(file + ' parses without syntax errors', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.doesNotThrow(() => new vm.Script(source, { filename: file }));
  });
}
