'use strict';

const { withOrganizationTransaction } = require('./tenant-context');

function createTenantRepository(pool) {
  const run = (context, callback) => withOrganizationTransaction(pool, context, callback);

  return {
    listContacts(context, limit = 500) {
      const safeLimit = Math.max(1, Math.min(1000, Number.isInteger(limit) ? limit : 500));
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT id, phone, name, city, offer, consent, created_at FROM contacts WHERE organization_id = $1 ORDER BY name, phone LIMIT $2',
          [context.organizationId, safeLimit]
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
           RETURNING id, phone, name, city, offer, consent, created_at`,
          [contact.id, context.organizationId, contact.phone, contact.name || '', contact.city || '', contact.offer || '', contact.consent === true]
        );
        return rows[0];
      });
    },

    findConsentedContactByPhone(context, phone) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT id, phone, name, city, offer, consent FROM contacts WHERE organization_id = $1 AND phone = $2 AND consent = TRUE LIMIT 1',
          [context.organizationId, phone]
        );
        return rows[0] || null;
      });
    },

    deleteContact(context, id) {
      return run(context, async client => {
        const { rowCount } = await client.query(
          'DELETE FROM contacts WHERE organization_id = $1 AND id = $2',
          [context.organizationId, id]
        );
        return rowCount > 0;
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

    saveTemplate(context, template) {
      return run(context, async client => {
        const { rows } = await client.query(
          `INSERT INTO message_templates (id, organization_id, name, category, body)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (id) DO UPDATE
             SET name = EXCLUDED.name, category = EXCLUDED.category, body = EXCLUDED.body
           WHERE message_templates.organization_id = EXCLUDED.organization_id
           RETURNING id, name, category, body, created_at`,
          [template.id, context.organizationId, template.name, template.category || 'Promo', template.body]
        );
        return rows[0];
      });
    },

    deleteTemplate(context, id) {
      return run(context, async client => {
        const { rowCount } = await client.query(
          'DELETE FROM message_templates WHERE organization_id = $1 AND id = $2',
          [context.organizationId, id]
        );
        return rowCount > 0;
      });
    },

    listMessages(context, limit = 100) {
      const safeLimit = Math.max(1, Math.min(500, Number.isInteger(limit) ? limit : 100));
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT id, contact_id, template_id, phone, body, status, message_date, created_at, confirmed_at FROM messages WHERE organization_id = $1 ORDER BY created_at DESC LIMIT $2',
          [context.organizationId, safeLimit]
        );
        return rows;
      });
    },

    createMessage(context, message) {
      return run(context, async client => {
        const { rows } = await client.query(
          `INSERT INTO messages (id, organization_id, contact_id, template_id, phone, body, status, message_date)
           VALUES ($1,$2,$3,$4,$5,$6,'prepared',$7)
           RETURNING id, contact_id, template_id, phone, body, status, message_date, created_at`,
          [message.id, context.organizationId, message.contactId || null, message.templateId || null, message.phone, message.body, message.messageDate]
        );
        return rows[0];
      });
    },

    confirmMessage(context, id, messageDate) {
      return run(context, async client => {
        const subscription = await client.query(
          `SELECT s.plan, s.status, s.trial_started_at, s.expires_at,
                  e.daily_message_limit, e.active AS entitlement_active
             FROM organization_subscriptions s
             LEFT JOIN organization_entitlements e ON e.organization_id=s.organization_id
            WHERE s.organization_id=$1 FOR UPDATE OF s`,
          [context.organizationId]
        );
        const current = subscription.rows[0];
        if (!current) return { error: 'subscription_missing' };
        const now = Date.now();
        const plan = String(current.plan || 'FREE').toUpperCase();
        const trialStart = current.trial_started_at ? new Date(current.trial_started_at).getTime() : now;
        const trialDaysLeft = Math.max(0, 3 - Math.floor((now - trialStart) / 86400000));
        const paidExpired = plan !== 'FREE' && current.expires_at && now > new Date(current.expires_at).getTime();
        const trialExpired = plan === 'FREE' && trialDaysLeft === 0;
        const inactive = !['active','trial'].includes(String(current.status || '').toLowerCase())
          || current.entitlement_active !== true;
        if (inactive || current.status === 'expired' || paidExpired || trialExpired) return { error: 'subscription_expired' };
        const dailyLimit = current.daily_message_limit == null ? Infinity : Number(current.daily_message_limit);
        if (dailyLimit !== Infinity) {
          const usage = await client.query(
            "SELECT COUNT(*)::int AS count FROM messages WHERE organization_id = $1 AND message_date = $2 AND status = 'opened'",
            [context.organizationId, messageDate]
          );
          if (Number(usage.rows[0]?.count || 0) >= dailyLimit) return { error: 'daily_limit' };
        }
        const { rows } = await client.query(
          `UPDATE messages SET status = 'opened', message_date = $3, confirmed_at = NOW()
           WHERE organization_id = $1 AND id = $2 AND status = 'prepared'
           RETURNING id, status, message_date, confirmed_at`,
          [context.organizationId, id, messageDate]
        );
        return rows[0] ? { message: rows[0] } : { error: 'message_not_prepared' };
      });
    },

    getSettings(context) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT settings, updated_at FROM organization_settings WHERE organization_id = $1 LIMIT 1',
          [context.organizationId]
        );
        return rows[0] || null;
      });
    },

    updateSettings(context, settings) {
      return run(context, async client => {
        const { rows } = await client.query(
          `INSERT INTO organization_settings (organization_id, settings, updated_at)
           VALUES ($1, $2::jsonb, NOW())
           ON CONFLICT (organization_id) DO UPDATE
             SET settings = organization_settings.settings || EXCLUDED.settings, updated_at = NOW()
           RETURNING settings, updated_at`,
          [context.organizationId, JSON.stringify(settings)]
        );
        return rows[0];
      });
    },

    getSubscription(context) {
      return run(context, async client => {
        const { rows } = await client.query(
          `SELECT s.plan, s.status, s.trial_started_at, s.activated_at, s.expires_at, s.updated_at,
                  e.daily_message_limit, e.max_active_users, e.features, e.active AS entitlement_active
             FROM organization_subscriptions s
             LEFT JOIN organization_entitlements e ON e.organization_id=s.organization_id
            WHERE s.organization_id=$1 LIMIT 1`,
          [context.organizationId]
        );
        return rows[0] || null;
      });
    },

    getDailyMessageCount(context, messageDate) {
      return run(context, async client => {
        const { rows } = await client.query(
          "SELECT COUNT(*)::int AS count FROM messages WHERE organization_id = $1 AND message_date = $2 AND status = 'opened'",
          [context.organizationId, messageDate]
        );
        return Number(rows[0]?.count || 0);
      });
    },

    listPayments(context) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT id, user_id, plan, amount_pkr, status, created_at, approved_at, (screenshot_data IS NOT NULL) AS has_screenshot FROM payment_submissions WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 100',
          [context.organizationId]
        );
        return rows;
      });
    },

    dashboardSummary(context, today, sevenDaysAgo) {
      return run(context, async client => {
        const [totals, daily, subscription, templates] = await Promise.all([
          client.query("SELECT COUNT(*) FILTER (WHERE status = 'opened')::int AS total_sent, COUNT(*) FILTER (WHERE status = 'opened' AND message_date = $2)::int AS today_sent FROM messages WHERE organization_id = $1", [context.organizationId, today]),
          client.query("SELECT message_date::text AS date, COUNT(*)::int AS count FROM messages WHERE organization_id = $1 AND status = 'opened' AND message_date >= $2 GROUP BY message_date ORDER BY message_date", [context.organizationId, sevenDaysAgo]),
          client.query(`SELECT s.plan, s.status, s.trial_started_at, s.activated_at, s.expires_at,
                               e.daily_message_limit, e.max_active_users, e.features, e.active AS entitlement_active
                          FROM organization_subscriptions s
                          LEFT JOIN organization_entitlements e ON e.organization_id=s.organization_id
                         WHERE s.organization_id=$1 LIMIT 1`, [context.organizationId]),
          client.query("SELECT COUNT(*)::int AS count FROM message_templates WHERE organization_id = $1", [context.organizationId])
        ]);
        return {
          totalSent: Number(totals.rows[0]?.total_sent || 0),
          todaySent: Number(totals.rows[0]?.today_sent || 0),
          templatesCount: Number(templates.rows[0]?.count || 0),
          subscription: subscription.rows[0] || null,
          last7Days: daily.rows
        };
      });
    },


    analyticsSummary(context, today, sevenDaysAgo) {
      return run(context, async client => {
        const [totals, daily, top] = await Promise.all([
          client.query("SELECT COUNT(*) FILTER (WHERE status='opened')::int AS confirmed_handoffs, COUNT(*) FILTER (WHERE status='prepared')::int AS prepared, COUNT(*)::int AS total FROM messages WHERE organization_id=$1", [context.organizationId]),
          client.query("SELECT message_date::text AS date, COUNT(*)::int AS count FROM messages WHERE organization_id=$1 AND status='opened' AND message_date >= $2 GROUP BY message_date ORDER BY message_date", [context.organizationId, sevenDaysAgo]),
          client.query("SELECT t.name, COUNT(*)::int AS count FROM messages m JOIN message_templates t ON t.id=m.template_id AND t.organization_id=m.organization_id WHERE m.organization_id=$1 GROUP BY t.id,t.name ORDER BY count DESC,t.name LIMIT 1", [context.organizationId])
        ]);
        const total = Number(totals.rows[0]?.total || 0);
        const confirmed = Number(totals.rows[0]?.confirmed_handoffs || 0);
        return { totalSent: confirmed, prepared: Number(totals.rows[0]?.prepared || 0),
          handoffConfirmationRate: total ? Number((confirmed / total * 100).toFixed(1)) : null,
          mostUsedTemplate: top.rows[0]?.name || '—', series: daily.rows };
      });
    },

    listUsers(context) {
      return run(context, async client => {
        const { rows } = await client.query(
          "SELECT u.id,u.name,u.username,u.active,m.role,m.created_at FROM organization_memberships m JOIN app_users u ON u.id=m.user_id WHERE m.organization_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,u.name",
          [context.organizationId]
        );
        return rows;
      });
    },

    createUser(context, user) {
      return run(context, async client => {
        const plan = await client.query(
          `SELECT s.plan, s.status, e.max_active_users, e.active AS entitlement_active
             FROM organization_subscriptions s
             LEFT JOIN organization_entitlements e ON e.organization_id=s.organization_id
            WHERE s.organization_id=$1 FOR UPDATE OF s`,
          [context.organizationId]
        );
        const current = plan.rows[0];
        if (String(current?.plan || '').toUpperCase() !== 'BUSINESS'
            || current?.entitlement_active !== true
            || String(current?.status || '').toLowerCase() !== 'active') {
          const error = new Error('An active Business plan is required to add team members.');
          error.code = 'PLAN_REQUIRES_BUSINESS'; throw error;
        }
        const userLimit = Number(current.max_active_users || 0);
        const count = await client.query('SELECT COUNT(*)::int AS count FROM organization_memberships m JOIN app_users u ON u.id=m.user_id WHERE m.organization_id=$1 AND u.active=TRUE', [context.organizationId]);
        if (userLimit < 1 || Number(count.rows[0]?.count || 0) >= userLimit) {
          const error = new Error('Business plan allows up to ' + userLimit + ' active users.');
          error.code = 'USER_LIMIT_REACHED'; throw error;
        }
        try {
          const { rows } = await client.query(
            'SELECT * FROM public.app_add_tenant_user($1,$2,$3,$4,$5)',
            [context.organizationId,user.id,user.name,user.username,user.passwordHash]
          );
          return rows[0] || null;
        } catch (error) {
          if (error.code === 'P0001' && error.message.includes('PLAN_REQUIRES_BUSINESS')) error.code = 'PLAN_REQUIRES_BUSINESS';
          if (error.code === 'P0001' && error.message.includes('USER_LIMIT_REACHED')) error.code = 'USER_LIMIT_REACHED';
          throw error;
        }
      });
    },

    deleteUser(context, userId) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT public.app_remove_tenant_user($1,$2) AS removed',
          [context.organizationId,userId]
        );
        return rows[0]?.removed === true;
      });
    },

    platformListPendingPayments(context) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT * FROM public.app_platform_list_pending_payments($1)',
          [context.userId]
        );
        return rows;
      });
    },

    platformDecidePayment(context, paymentId, decision, reason) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT * FROM public.app_platform_decide_payment($1,$2,$3,$4)',
          [context.userId, paymentId, decision, reason || null]
        );
        return rows[0] || null;
      });
    },

    platformPaymentAudit(context, paymentId) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT * FROM public.app_platform_payment_audit($1,$2)',
          [context.userId, paymentId]
        );
        return rows;
      });
    },

    platformPaymentScreenshot(context, paymentId) {
      return run(context, async client => {
        const { rows } = await client.query(
          'SELECT public.app_platform_payment_screenshot($1,$2) AS screenshot',
          [context.userId, paymentId]
        );
        return rows[0]?.screenshot || null;
      });
    },

    createPayment(context, payment) {
      return run(context, async client => {
        const { rows } = await client.query(
          'INSERT INTO payment_submissions (id, organization_id, user_id, plan, amount_pkr, screenshot_data, status) VALUES ($1,$2,$3,$4,$5,$6,\'pending\') RETURNING id, plan, amount_pkr, status, created_at',
          [payment.id, context.organizationId, context.userId, payment.plan, payment.amount, payment.screenshotData || null]
        );
        return rows[0];
      });
    }
  };
}

module.exports = { createTenantRepository };
