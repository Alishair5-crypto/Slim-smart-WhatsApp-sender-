'use strict';

const { withOrganizationTransaction } = require('./tenant-context');

// All methods require authenticated organization context. RLS provides a
// second, database-enforced boundary if a query accidentally omits its filter.
function createTenantRepository(pool) {
  const run = (context, callback) => withOrganizationTransaction(pool, context, callback);

  return {
    listContacts(context) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT id, phone, name, city, offer, consent, created_at FROM contacts WHERE organization_id = $1 ORDER BY name, phone',
          [context.organizationId]
        );
        return rows;
      });
    },

    upsertContact(context, contact) {
      return run(context, async client => {
        const { rows } = await client.query(
          `INSERT INTO contacts (id, organization_id, phone, name, city, offer, consent)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (organization_id, phone) DO UPDATE
             SET name = EXCLUDED.name, city = EXCLUDED.city, offer = EXCLUDED.offer, consent = EXCLUDED.consent
           RETURNING id, phone, name, city, offer, consent`,
          [contact.id, context.organizationId, contact.phone, contact.name || '', contact.city || '', contact.offer || '', contact.consent === true]
        );
        return rows[0];
      });
    },

    listTemplates(context) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT id, name, category, body, created_at FROM message_templates WHERE organization_id = $1 ORDER BY created_at DESC',
          [context.organizationId]
        );
        return rows;
      });
    },

    createTemplate(context, template) {
      return run(context, async client => {
        const { rows } = await client.query(
          'INSERT INTO message_templates (id, organization_id, name, category, body) VALUES ($1,$2,$3,$4,$5) RETURNING id, name, category, body',
          [template.id, context.organizationId, template.name, template.category || 'Promo', template.body]
        );
        return rows[0];
      });
    },

    listMessages(context, limit = 100) {
      const safeLimit = Math.max(1, Math.min(500, Number.isInteger(limit) ? limit : 100));
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT id, contact_id, template_id, phone, body, status, message_date, created_at FROM messages WHERE organization_id = $1 ORDER BY created_at DESC LIMIT $2',
          [context.organizationId, safeLimit]
        );
        return rows;
      });
    },

    createPayment(context, payment) {
      return run(context, async client => {
        const { rows } = await client.query(
          'INSERT INTO payment_submissions (id, organization_id, user_id, plan, amount_pkr, screenshot_data, status) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, plan, amount_pkr, status, created_at',
          [payment.id, context.organizationId, context.userId, payment.plan, payment.amount, payment.screenshotData || null, 'pending']
        );
        return rows[0];
      });
    }
  };
}

module.exports = { createTenantRepository };
