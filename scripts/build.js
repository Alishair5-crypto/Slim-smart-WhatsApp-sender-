'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const scanRoots = ['', 'public', 'scripts', 'test'];
const files = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && entry.name.endsWith('.js')) files.push(full);
  }
}

for (const relative of scanRoots) walk(path.join(root, relative));
const unique = [...new Set(files)].sort();
if (!unique.length) throw new Error('Build found no JavaScript source files.');

for (const file of unique) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
}

for (const file of ['public/index.html', 'public/tenant-app.html', 'public/tenant-app.js']) {
  if (!fs.existsSync(path.join(root, file))) throw new Error('Required application asset is missing: ' + file);
}

const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const frontend = fs.readFileSync(path.join(root, 'public/tenant-app.js'), 'utf8');
const requiredTenantMappings = [
  "if(url==='/api/login')return '/api/tenant/login';",
  "if(url==='/api/me')return '/api/tenant/me';",
  "if(url==='/api/dashboard')return '/api/tenant/v1/dashboard';",
  "if(url==='/api/templates')return '/api/tenant/v1/templates';",
  "if(url==='/api/send/prepare')return '/api/tenant/v1/messages/prepare';",
  "if(url==='/api/analytics')return '/api/tenant/v1/analytics';",
  "if(url==='/api/subscription')return '/api/tenant/v1/subscription';",
  "if(url==='/api/payments')return '/api/tenant/v1/payments';",
  "if(url==='/api/settings')return '/api/tenant/v1/settings';",
  "if(url==='/api/users')return '/api/tenant/v1/users';"
];
for (const mapping of requiredTenantMappings) {
  if (!frontend.includes(mapping)) throw new Error('Active screen is missing tenant API mapping: ' + mapping);
}
const flag = server.indexOf("const tenantAuthEnabled=process.env.TENANT_AUTH_ENABLED==='true';");
const dbInit = server.indexOf('let db;');
if (flag < 0 || dbInit < 0 || flag > dbInit) {
  throw new Error('Tenant auth feature flag must initialize before database startup.');
}
if (!server.includes("if(tenantAuthEnabled)return;")) {
  throw new Error('Tenant mode must skip legacy app_state initialization.');
}
if (!server.includes('Legacy API routes are disabled while tenant authentication is enabled.')) {
  throw new Error('Tenant mode must block legacy shared-state API routes.');
}
if (!server.includes("app.use('/api/tenant/v1',createTenantBusinessRouter({pool,secret}))")) {
  throw new Error('Tenant business API router is not mounted.');
}
const provisioning = fs.readFileSync(path.join(root, 'tenant-provisioning-http.js'), 'utf8');
if (!server.includes("app.post('/api/tenant/bootstrap'") || !server.includes("app.post('/api/admin/create'")) {
  throw new Error('Staging-only provisioning routes are not mounted.');
}
if (!provisioning.includes("STAGING_BOOTSTRAP_ENABLED === 'true'") ||
    !provisioning.includes('STAGING_VERCEL_PROJECT_ID') ||
    !provisioning.includes('timingSafeEqual')) {
  throw new Error('Provisioning must require staging project identity, an explicit flag and constant-time token validation.');
}
if (!provisioning.includes('PRODUCTION_PROJECT_ID')) {
  throw new Error('Provisioning must explicitly reject the production Vercel project.');
}
const repository = fs.readFileSync(path.join(root, 'tenant-repository.js'), 'utf8');
if (repository.includes('INSERT INTO app_users') ||
    repository.includes('INSERT INTO organization_memberships') ||
    repository.includes('DELETE FROM organization_memberships')) {
  throw new Error('Tenant identity and membership mutations must use controlled database functions.');
}
if (!repository.includes('public.app_add_tenant_user') ||
    !repository.includes('public.app_remove_tenant_user')) {
  throw new Error('Controlled tenant user mutation functions are not used by the repository.');
}

console.log('Build validation passed: ' + unique.length + ' JavaScript files syntax-checked; required assets and tenant cutover guards verified.');
