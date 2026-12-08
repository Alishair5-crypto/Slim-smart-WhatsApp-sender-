'use strict';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class TenantContextError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'TenantContextError';
    this.status = status;
  }
}

function requireTenantContext(context) {
  const organizationId = String(context?.organizationId || '');
  const userId = String(context?.userId || '');
  if (!UUID_RE.test(organizationId)) throw new TenantContextError('A valid organization context is required');
  if (!userId || userId.length > 256) throw new TenantContextError('An authenticated user context is required', 401);
  return { organizationId, userId };
}

// Must wrap every tenant-owned query in one transaction. SET LOCAL is cleared
// automatically at COMMIT/ROLLBACK, preventing pooled-connection context leaks.
async function withOrganizationTransaction(pool, context, work) {
  if (!pool || typeof pool.connect !== 'function') throw new TypeError('A PostgreSQL pool is required');
  if (typeof work !== 'function') throw new TypeError('A transaction callback is required');
  const tenant = requireTenantContext(context);
  const client = await pool.connect();
  let begun = false;
  try {
    await client.query('BEGIN');
    begun = true;
    await client.query(
      "SELECT set_config('app.organization_id', $1, true), set_config('app.user_id', $2, true)",
      [tenant.organizationId, tenant.userId]
    );
    const result = await work(client, tenant);
    await client.query('COMMIT');
    begun = false;
    return result;
  } catch (error) {
    if (begun) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { TenantContextError, requireTenantContext, withOrganizationTransaction };
