# Milestone Verification Addendum — 2026-12-08

Branch: `milestone/reconciliation-backup`
Latest code commit before this addendum: `75fcb4d81ae76afde5a93bac36c05f3d3d59b555`
Production merge: NOT performed. PR #12 remains open/unmerged.

## Reconciliation
- Legacy JSONB -> relational SQL comparison: 32 matched, 0 mismatched, 22 missing across the user/template fields evaluated on the durable backup source.
- The missing fields are CreatedAt/UpdatedAt, which do not exist in the legacy user/template objects. No timestamps were fabricated.
- Contacts/messages/payments arrays are empty on that durable source branch.
- `scripts/reconcile-legacy-fields.js` is the read-only field-level generator; `npm run db:reconcile:fields` is wired in package.json.
- `integrityVerified=false`: the full generated report has not been run end-to-end, and source timestamps cannot be reconstructed.

## Backup / restore and database security
- Fresh isolated backup clone: `br-wild-unit-bi0q6wbm`.
- Isolated restore-test clone: `br-restless-shape-bihloiau`.
- The restore source predates the current expiring RLS test branch's second tenant and audit fixture. Tenant A/B fixtures were replayed into the isolated restore clone; this is a restore-clone + fixture replay, not a byte-for-byte clone of the current expiring test branch.
- A dedicated `slimsmart_runtime` login role was created on the restored clone. Verified `rolbypassrls=false`, and it owns zero tenant tables.
- Applied the least-privilege grants represented by `migrations/006_runtime_role_least_privilege.sql`; the migration's role/RLS guard passed.
- RLS verification using the actual `slimsmart_runtime` connection:
  - Tenant A sees A contact=1, templates=10, messages=1.
  - Tenant B sees B contact=1, templates=1, messages=1.
  - Cross-tenant SELECT results are 0 in both directions.
  - Cross-tenant INSERT rejected by PostgreSQL RLS with SQLSTATE 42501.
  - Runtime role cannot read legacy `app_state` or `app_users.password_hash`.
- Payment audit function returned the approved BUSINESS payment audit row (Rs. 10,000; actor RLS Verify Admin).
- Self-approval attempt rejected with SQLSTATE 42501.
- Login rate limiter allowed attempts 1 and 2 and blocked attempt 3 at a 2-attempt test threshold.
- Important: the existing `slimsmart_app` role remains BYPASSRLS and table owner. The dedicated staging deployment must use `slimsmart_runtime`; do not reuse the old role for staging or production cutover.

## Frontend/API conversion
- Existing tenant-authenticated route wiring is in `server.js`: when `TENANT_AUTH_ENABLED` is true, /, /send, /templates, /analytics, /subscription and /settings serve `public/tenant-app.html`.
- `public/tenant-app.js` maps these screens to `/api/tenant/v1/*` endpoints. Legacy JSONB APIs are not used by those tenant screens.
- Browser E2E is still required to verify real browser session expiry, message flow, user-limit UI and all navigation paths.

## CI
- GitHub Actions run #106, workflow “Node tests”: PASS.
- `npm install`: PASS.
- `npm test`: PASS.

## Dedicated Vercel staging
- Dedicated project created: `slim-smart-staging` (`prj_M1uZUnq72y0G7tFdDZoXNstqNrGn`).
- Staging domain allocated: `slim-smart-staging.vercel.app` (verified domain; no deployment attached yet).
- Staging-only variables configured: sensitive DATABASE_URL using `slimsmart_runtime`, sensitive SESSION_SECRET, and `TENANT_AUTH_ENABLED=true`.
- Deployment was blocked by Vercel API error 402: `api-deployments-free-per-day` (more than 100 deployments; retry after 86,400 seconds). No CLI fallback was available in this session.
- Therefore there is no live staging URL yet, and browser E2E / deploy-rollback rehearsal remain NOT RUN.
- No Preview or Production tenant feature flag was enabled. No production deployment, alias, or database was changed.

## Release gate
Do not merge or promote until: (1) full reconciliation report is generated and timestamp policy resolved, (2) exact full-state backup/restore from the expiring test branch is completed, (3) staging deployment succeeds, (4) browser E2E and three-user Business plan tests pass, and (5) deploy/rollback rehearsal is recorded.
