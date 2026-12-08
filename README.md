# Slim Smart WhatsApp Sender

Mobile-first WhatsApp message preparation and business management dashboard for small businesses in Pakistan.

## Stack
- Node.js + Express
- HTML, CSS and browser JavaScript
- JSON file store (\`data.json\`) for local development
- Vercel Express deployment

## Local run
1. Install Node.js 20 or newer.
2. Run \`npm install\`.
3. Run \`npm start\`.
4. Open \`http://localhost:3000\`.
5. Testing login: \`admin\` / \`1234\`.

The first server start creates \`data.json\` and seeds the 10 built-in templates and the test admin account. Set \`ADMIN_PASSWORD\` and \`SESSION_SECRET\` before using any non-test environment.

## Important production storage limitation
Vercel Functions have an ephemeral writable filesystem. This app currently writes the JSON store to \`/tmp/slim-smart-data.json\` on Vercel so it can start without filesystem errors, but \`/tmp\` is not durable and may be isolated between function instances. Customer records, settings, payment screenshots and message history can be lost. Configure a persistent database or durable object storage before real customer use. Do not treat this Vercel JSON mode as production-safe storage.

## WhatsApp behaviour
- Message actions open \`https://wa.me/\` with a prefilled message.
- A person must review and press Send inside WhatsApp.
- Media files must be attached manually inside WhatsApp after it opens.
- CSV import creates a sequential contact queue. It does not run unattended bulk sending.
- Marketing messages require an explicit opt-in confirmation and a consented contact record.
- \`wa.me\` does not provide delivery/read receipts. Analytics records WhatsApp chat opens after the user confirms the action; it cannot verify that the recipient received or read the message.
- Auto-reply is currently a Business-plan setting only. Actual incoming-message auto-replies require a WhatsApp Business API provider and a verified webhook; this build blocks enabling auto-reply until that integration exists.

## Plans
- Free trial: 3 days, 50 confirmed messages/day
- Pro: 800 confirmed messages/day, Rs. 7,000/month
- Business: unlimited confirmed messages/day, up to 3 active users, Rs. 10,000/month

Payments submitted in the app remain pending until an admin approves them. The testing admin can activate plans manually from the Subscription screen.

## Security checklist before launch
- Change the test admin password via \`ADMIN_PASSWORD\`.
- Set a strong random \`SESSION_SECRET\`.
- Configure durable storage and protected file storage.
- Add account recovery and user password management.
- Confirm local payment receipts manually; do not automatically trust uploaded screenshots.
- Add rate limiting and audit logging before multi-tenant commercial use.


## SaaS security milestone status

This milestone adds hosted session-secret enforcement, shorter secure sessions, basic login throttling, and an authenticated password-change flow. It does **not** yet provide tenant isolation or normalized relational business tables. The current shared JSONB application-state model remains unsuitable for multi-tenant production use until the next database-architecture milestone is completed and tested.


## Tenant database foundation milestone

The additive tenant-aware PostgreSQL schema is in `migrations/001_tenant_schema.sql`.
It introduces organizations, global users, organization memberships, tenant-scoped settings,
subscriptions, contacts, templates, messages and payment submissions. Tenant-owned records
carry an `organization_id` and indexes begin with that key.

### Controlled legacy copy

After reviewing the migration and taking a database backup, run:

```bash
npm run db:migrate:legacy
```

The migration copies the existing `app_state` JSONB snapshot into one
`legacy-default` organization inside a transaction. It is idempotent, locks the
legacy row while copying, records its version, and deliberately retains the original
`app_state` row unchanged. It does not switch application API routes to the new
tables. That application cutover, tenant-scoped authorization, row-level security,
and two-tenant isolation tests are separate required work before production use.

**Do not run this migration against production until a verified backup and a reviewed
cutover plan exist.**


## Tenant isolation layer (next milestone)

- `tenant-context.js` requires both a UUID organization ID and authenticated user ID.
- `withOrganizationTransaction(pool, context, callback)` sets PostgreSQL transaction-local tenant identity using `set_config(..., true)`. The identity is cleared automatically when the transaction ends, avoiding pooled-connection context leakage.
- `tenant-repository.js` provides tenant-scoped contact, template, message and payment operations.
- `migrations/002_tenant_row_level_security.sql` enables row-level security and membership-checked policies on organization-owned tables.
- Run unit tests with `npm test`.

**Cutover gate:** These files are a tenant-isolation foundation, not a completed application cutover. Existing Express routes still use the legacy shared `db` object. Do not enable the RLS migration on the live database until the application routes have been switched to the tenant repository and the DB role, membership bootstrap and rollback path have been verified. A production deployment must not claim tenant isolation until two-organization integration tests pass.


## Tenant authentication bootstrap milestone

- `tenant-auth.js` creates an organization, owner account, owner membership, organization settings and free-trial subscription in one PostgreSQL transaction.
- Username and organization-name validation happens before database writes; all SQL values are parameterized.
- A failed bootstrap rolls back the entire transaction. A login lookup joins the user to an organization membership and returns the organization context required for a tenant session.
- Unit tests cover atomic creation, rollback/release, and parameterized username lookup.

**Cutover status:** this is the authentication/bootstrap service layer only. Existing Express login and business API routes still use the legacy shared `app_state` model. The new service is not wired into the active login UI, tenant sessions, or CRUD routes. No Neon migration, RLS activation, production deployment, or customer-data change is performed by this milestone. Do not enable customer signup or claim tenant isolation until session issuance, organization selection, tenant-scoped route conversion, and two-organization integration tests are complete.


## Tenant session security milestone

- Added HMAC-signed tenant-bound session tokens containing user ID, organization ID, role, issue time and expiry.
- Token verification uses constant-time signature comparison and rejects malformed, tampered, expired, oversized, or invalid-role sessions.
- Added PostgreSQL membership revalidation on session resolution so disabled users and removed memberships are denied even if a signed cookie has not expired.
- Corrected whitespace normalization for business and owner names.
- Added unit coverage for signature verification, tampering, expiry, invalid claims, and membership revalidation.
- Public architecture references and adoption decisions are documented in `docs/OPEN_SOURCE_REFERENCES.md`.

**Cutover boundary:** the tenant session helper is not yet wired into the live Express `auth` middleware or browser login. Existing business routes still use the legacy shared `app_state` model. No production database migration or RLS activation was performed. The session helper's tests use a controlled PostgreSQL-pool stub; a real Neon/PostgreSQL integration test is still required.


## Tenant authentication HTTP integration milestone

- Added opt-in tenant authentication endpoints: `POST /api/tenant/login`, `GET /api/tenant/me`, and `POST /api/tenant/logout`.
- Tenant sessions use a separate `ss_tenant_session` HttpOnly cookie; hosted deployments mark it Secure and it uses SameSite=Strict.
- Login checks the relational `app_users` and `organization_memberships` records, and session reads revalidate the active user and membership in PostgreSQL.
- Tenant login has a per-instance in-memory attempt throttle (10 failed attempts / 15 minutes). This is not a distributed production rate limiter.
- Accounts with more than one organization membership are rejected with HTTP 409 instead of silently selecting an arbitrary workspace.

### Activation and safety boundary

The routes are disabled unless `TENANT_AUTH_ENABLED=true` is set. They are deliberately separate from the existing legacy login and do not grant access to the current legacy business API routes. Do not enable the flag for customer traffic yet: the existing dashboard, contacts, templates, messages, payments, subscriptions and user-management APIs still read/write the shared `app_state` JSONB object.

The tenant relational migration must be applied to a dedicated test database first. Existing users must be migrated and reconciled, workspace selection must be implemented for multi-organization accounts, and tenant-scoped business APIs plus real two-tenant PostgreSQL/RLS tests must be completed before any production authentication cutover. No live Neon migration, production data change, or production deployment is performed by this milestone.


## Tenant-aware business API milestone

The additive API router is implemented in `tenant-business-api.js` and mounted under `/api/tenant/v1` only when `TENANT_AUTH_ENABLED=true`.

Available tenant endpoints:
- `GET/POST /contacts`, `DELETE /contacts/:id`
- `GET/POST /templates`, `DELETE /templates/:id`
- `GET /messages`, `POST /messages/prepare`, `POST /messages/:id/confirm-opened`
- `GET/PUT /settings`
- `GET /subscription`, `POST /payments`

Every request requires the tenant session cookie. Organization identity comes only from the verified session; clients cannot choose an organization ID. Repository operations use a PostgreSQL transaction and transaction-local `app.organization_id` / `app.user_id` values. Mutations require a same-origin JSON request. Settings and payment submissions require owner/admin membership. Marketing message preparation requires a consented contact and retains the manual WhatsApp Send boundary.

### Required database migration order

On a dedicated disposable/test database, apply these files in order:
1. `migrations/001_tenant_schema.sql`
2. `migrations/002_tenant_row_level_security.sql`
3. `migrations/003_tenant_auth_bootstrap_function.sql`

Migration 003 provides the controlled SECURITY DEFINER login lookup needed because membership RLS otherwise blocks a pre-session login query. Session revalidation now sets transaction-local tenant context before reading membership rows. Review the function owner and database grants for your deployment's actual database role before applying.

### Cutover boundary

The new API is additive and feature-flagged. Existing dashboard endpoints and UI still use the legacy shared `app_state` object; the browser UI has not been switched to these new routes. The tenant feature flag is not enabled in Vercel. Do not apply the migrations to the live Neon database, enable the feature flag, or treat the application as production multi-tenant until a dedicated PostgreSQL test database has run all migrations and passed two-organization RLS integration tests, and legacy data has been reconciled into organizations.

GitHub Actions now runs `npm test` on branch pushes and pull requests. A passing CI run is required before merge. The test suite uses controlled pool stubs; it does not replace a real PostgreSQL isolation test.


### Milestone 10 verification update

GitHub Actions Node test workflow completed successfully on the milestone branch: **21 tests passed, 0 failed**. These are automated unit/contract tests using controlled PostgreSQL pool stubs. A real Neon/PostgreSQL two-organization RLS test has not yet been run.
