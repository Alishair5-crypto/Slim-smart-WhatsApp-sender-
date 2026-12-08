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


## Milestone 11 — PostgreSQL verification and legacy reconciliation tooling

### Real two-tenant RLS integration suite

The opt-in integration suite is `test/postgres-rls.integration.test.js`. It applies migrations 001–003 only to an explicitly named disposable database and checks:
- the runtime role is not SUPERUSER and does not have BYPASSRLS;
- the runtime role does not own tenant tables;
- tenant A and tenant B can only read their own contact rows;
- cross-tenant INSERT is rejected and cross-tenant UPDATE/DELETE affect zero rows;
- the bounded login bootstrap function returns the intended workspace;
- revoking membership removes row visibility immediately.

It is skipped by default. To run it, provide:
- `TEST_DATABASE_URL`: disposable database URL; its database name must include `test`, `sandbox`, or `ci`;
- `TEST_DATABASE_RUNTIME_ROLE`: an existing least-privilege role, not a table owner, SUPERUSER, or BYPASSRLS role;
- `TEST_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_A_DISPOSABLE_TEST_DATABASE`.

The test refuses the known production Neon project host and refuses a URL equal to `DATABASE_URL`. The migration/test suite creates schema objects and grants test-role privileges, so do not point it at a customer or production database. The database administrator used by `TEST_DATABASE_URL` must be able to apply migrations and `SET ROLE` to the test runtime role.

### Legacy data reconciliation

After the legacy-copy migration has been run on the same disposable test database, run:

```bash
npm run db:reconcile:legacy
```

This read-only report compares legacy JSON array counts with relational counts for users, contacts, templates, messages and payments, and checks the organization/settings/subscription rows. It refuses the known production Neon project and requires the same explicit test-database confirmation.

Count parity is only a first reconciliation gate. It does not prove field-level equality, attachment integrity, password compatibility, audit completeness, or successful backup/restore. Those checks remain required before cutover.

### Remaining cutover gates

- Real PostgreSQL RLS suite must pass on a disposable test database using the same privilege model intended for runtime.
- Field-level legacy reconciliation, backup/restore rehearsal and rollback rehearsal remain required.
- Dashboard browser routes must be switched to tenant APIs and verified end-to-end.
- Tenant payment approval needs a separate platform-admin authorization boundary and an immutable approval/rejection audit trail; workspace owners must not be able to approve their own payment submissions.
- Do not enable `TENANT_AUTH_ENABLED` for customer traffic or run migrations against the live Neon database until all gates are reviewed and explicitly authorized.


## Milestone 12 — tenant dashboard and payment governance

This milestone adds an opt-in tenant dashboard at `/` when `TENANT_AUTH_ENABLED=true`. The dashboard reads its totals, seven-day activity, template count and plan from `GET /api/tenant/v1/dashboard`; it does not read the legacy shared `app_state` dashboard API. The original dashboard remains the default while the tenant feature flag is off. A direct preview page is available at `/tenant-dashboard`.

Platform payment governance is exposed under `/api/tenant/v1/platform-admin/payments`. The platform-admin allowlist is stored in `platform_admins`; payment decisions run through narrowly scoped SECURITY DEFINER functions in migration 004. The database locks the payment row, accepts only a pending request, blocks self-approval, activates the approved tenant plan for 30 days, and records decision, actor, amount, plan, reason and timestamp in `payment_decisions`. The browser UI exposes approve/reject and audit history. To bootstrap a platform administrator, a database operator must insert the intended existing `app_users.id` into `platform_admins` after verifying the account identity. Do not expose this table or an admin-bootstrap endpoint to tenant users.

Approval/rejection returns a customer notification message for manual WhatsApp sharing. It does not automatically send WhatsApp messages: automatic notifications require an official WhatsApp Business API integration and a verified provider setup. Screenshot storage remains in PostgreSQL for this milestone; move it to private object storage before scaling.

### Shared login throttling

Migration 005 adds atomic PostgreSQL-backed IP and username/IP rate-limit counters. Tenant login no longer relies on an in-memory Map, so counters are shared across serverless instances. The tenant login route requires migrations 001–005 to be applied in order before enabling `TENANT_AUTH_ENABLED`.

### Disposable PostgreSQL verification

The integration suite now requires two different connection strings to the same disposable database:
- `TEST_DATABASE_URL`: migration/fixture administrator connection.
- `TEST_DATABASE_RUNTIME_URL`: application runtime connection authenticated directly as the restricted role.
- `TEST_DATABASE_RUNTIME_ROLE`: exact role name used by the runtime URL; must be neither SUPERUSER nor BYPASSRLS and must not own tenant tables.
- `TEST_DATABASE_CONFIRM=I_UNDERSTAND_THIS_IS_A_DISPOSABLE_TEST_DATABASE`.

The test runs migrations 001–005, checks tenant A/B visibility and cross-tenant write isolation, tests membership revocation, verifies payment self-approval rejection and approval/rejection audit records, and checks shared rate-limit counters. The test remains skipped unless all explicit disposable-database variables are configured. No production database URL should ever be supplied.

### Current cutover boundary

This is still a staging milestone, not a production release. It does not automatically run migrations, seed the platform-admin allowlist, enable the tenant flag, alter production data, or merge to the production branch. The remaining gates are: run the real PostgreSQL suite against the disposable DB; complete field-level legacy reconciliation and verified backup/restore; verify the complete dashboard/payment browser flow on a staging deployment; finish conversion of the remaining legacy screens and APIs before customer-wide tenant-auth activation; and rehearse rollback. The legacy login is blocked when tenant auth is enabled, but the rest of the legacy UI remains outside this dashboard-only conversion.


### Executed disposable PostgreSQL verification (2026-12-08)

A separate Neon child branch `slim-smart-rls-test` (branch ID `br-little-wave-bihl0d55`) was created from the project branch. The test database `slimsmart_test` was created inside that child branch; migrations 001–005 were applied there only. A separate runtime role `slimsmart_rls_runtime` was used for tenant queries and verified to have both `rolsuper=false` and `rolbypassrls=false`; it does not own the tenant tables (the owner is `slimsmart_app`).

Observed database checks:
- Tenant A sees only Contact A and Tenant A settings; Tenant B sees only Contact B and Tenant B settings.
- Tenant A cross-tenant UPDATE and DELETE affect zero rows.
- Tenant A cross-tenant INSERT is rejected by PostgreSQL with SQLSTATE 42501.
- Removing Tenant A membership immediately removes its row visibility.
- Login bootstrap function returns the expected membership.
- A payment submitter attempting self-approval is rejected with SQLSTATE 42501.
- A different authorized platform admin approves the payment; the subscription is activated and the audit row records actor and amount.
- A separate payment is rejected with a reason and an audit record.
- PostgreSQL rate-limit counters allow attempts 1 and 2 and block attempt 3 at a limit of 2.

These were executed as live SQL transactions against the isolated Neon test branch using the restricted runtime role. This is real PostgreSQL/RLS evidence, but it is not yet a GitHub Actions run of the Node integration harness. The test branch is separate from the production/default branch; no production migrations or writes were made.

GitHub Actions on current PR head `1d7e27aea998abe546f41e52da6fab9b6376afae`: 30 tests, 29 passed, 0 failed, 1 skipped. The skipped item remains the opt-in Node-driven integration harness; the live SQL checks above were executed independently.
