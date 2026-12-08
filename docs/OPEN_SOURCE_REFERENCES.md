# Public open-source engineering references

Reviewed on 8 December 2026. These projects are references for architecture and engineering practices; Slim Smart remains on its existing Express + node-postgres + Neon + Vercel stack. No wholesale framework migration or copied application source is intended.

| Repository | Public stars observed during research | Relevant ideas | Adoption decision |
|---|---:|---|---|
| [ixartz/SaaS-Boilerplate](https://github.com/ixartz/SaaS-Boilerplate) | 7.5k | Multi-tenancy, roles/permissions, logging, tests and maintainable SaaS structure | Use as a product architecture reference; do not migrate this app to its Next.js stack |
| [graphile/starter](https://github.com/graphile/starter) | 1.8k | Organization/account model, PostgreSQL-centric SaaS, migrations and background work | Use as a reference for database-first organization and membership design |
| [brianc/node-postgres](https://github.com/brianc/node-postgres) | See live repository | PostgreSQL pool/client lifecycle and transaction patterns | Keep using the existing `pg` dependency; follow upstream transaction/pool guidance |
| [express-rate-limit/express-rate-limit](https://github.com/express-rate-limit/express-rate-limit) | See live repository | Request throttling and shared-store considerations | Evaluate for production login/API limits; do not assume in-memory counters are distributed |
| [colinhacks/zod](https://github.com/colinhacks/zod) | See live repository | Request/environment schema validation | Candidate for a later validation layer; avoid adding dependencies without a route migration plan |

## Engineering decisions

- Prefer incremental extraction over replacing the working Express application with a new framework.
- Derive organization identity from a verified server-side session and database membership. Never trust a tenant ID supplied by the browser as authorization.
- Keep parameterized SQL, transaction-local tenant context, and PostgreSQL RLS as defense in depth.
- Validate tenant isolation with at least two organizations in a real PostgreSQL integration test before activating RLS in production.
- WhatsApp remains user-initiated through `wa.me`; do not adopt unofficial WhatsApp Web libraries as an outbound automation engine.
- Verify each upstream project's current license and maintenance status before copying code or adding it as a dependency. Star counts are popularity signals, not security or quality certification.
