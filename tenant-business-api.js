'use strict';

const express = require('express');
const crypto = require('node:crypto');
const { resolveTenantSession } = require('./tenant-session');
const { readCookie } = require('./tenant-auth-http');
const { createTenantRepository } = require('./tenant-repository');

const PHONE_RE = /^923\d{9}$/;
const PLANS = { PRO: 7000, BUSINESS: 10000 };
const ALLOWED_SETTINGS = ['businessName', 'whatsappNumber', 'defaultMessage', 'autoReplyEnabled', 'autoReplyText'];

function normalizePhone(value) {
  let phone = String(value || '').replace(/\D/g, '');
  if (phone.startsWith('0')) phone = '92' + phone.slice(1);
  if (phone.startsWith('3') && phone.length === 10) phone = '92' + phone;
  return phone;
}

function karachiDate() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
}

function subscriptionAccess(subscription, now = Date.now()) {
  if (!subscription) return { allowed: false, error: 'subscription_missing', limit: 0, maxUsers: 0 };
  const plan = String(subscription.plan || 'FREE').toUpperCase();
  const start = subscription.trial_started_at ? new Date(subscription.trial_started_at).getTime() : now;
  const daysLeft = Math.max(0, 3 - Math.floor((now - (Number.isFinite(start) ? start : now)) / 86400000));
  const paidExpired = plan !== 'FREE' && subscription.expires_at && now > new Date(subscription.expires_at).getTime();
  const trialExpired = plan === 'FREE' && daysLeft === 0;
  const status = String(subscription.status || '').toLowerCase();
  const inactiveStatus = !['active', 'trial'].includes(status);
  const entitlementInactive = subscription.entitlement_active === false;
  const expired = status === 'expired' || inactiveStatus || entitlementInactive || !!paidExpired || trialExpired;
  const limit = subscription.daily_message_limit == null
    ? (plan === 'BUSINESS' ? Infinity : plan === 'PRO' ? 800 : 50)
    : Number(subscription.daily_message_limit);
  const maxUsers = Number(subscription.max_active_users || (plan === 'BUSINESS' ? 3 : 1));
  return { allowed: !expired, error: expired ? 'subscription_expired' : null, limit, maxUsers, daysLeft };
}

function createTenantBusinessRouter({ pool, secret }) {
  if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
    throw new TypeError('A PostgreSQL pool is required for tenant business APIs.');
  }
  const router = express.Router();
  const repository = createTenantRepository(pool);

  router.use(async (req, res, next) => {
    try {
      const token = readCookie(req.headers.cookie, 'ss_tenant_session');
      const session = await resolveTenantSession(pool, token, secret);
      if (!session) return res.status(401).json({ error: 'Tenant login required.' });
      req.tenant = {
        userId: session.userId,
        organizationId: session.organizationId,
        role: session.role
      };
      next();
    } catch (error) {
      console.error('Tenant session resolution failed:', error.message);
      res.status(503).json({ error: 'Tenant authentication is temporarily unavailable.' });
    }
  });

  // SameSite cookies are not a complete CSRF strategy. Require same-origin JSON
  // requests for every state-changing endpoint.
  router.use((req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    const origin = req.get('origin');
    let originHost = '';
    try { originHost = new URL(origin).host; } catch { return res.status(403).json({ error: 'A valid same-origin request is required.' }); }
    if (originHost !== req.get('host') || !String(req.get('content-type') || '').toLowerCase().startsWith('application/json')) {
      return res.status(403).json({ error: 'Cross-origin or non-JSON mutation rejected.' });
    }
    next();
  });

  const ownerOrAdmin = (req, res, next) => ['owner', 'admin'].includes(req.tenant.role)
    ? next() : res.status(403).json({ error: 'Owner or admin permission required.' });

  router.get('/dashboard', async (req, res) => {
    try {
      const today = karachiDate();
      const since = new Date(Date.now() - 6 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
      const data = await repository.dashboardSummary(req.tenant, today, since);
      const access = subscriptionAccess(data.subscription);
      res.json({
        totalSent: data.totalSent,
        todaySent: data.todaySent,
        templatesCount: data.templatesCount,
        activePlan: data.subscription?.plan || 'FREE',
        subscriptionStatus: data.subscription?.status || 'missing',
        daysLeft: access.daysLeft ?? 0,
        dailyLimit: access.limit === Infinity ? 'Unlimited' : access.limit,
        last7Days: data.last7Days
      });
    } catch (error) {
      console.error('Tenant dashboard query failed:', error.message);
      res.status(503).json({ error: 'Dashboard data is temporarily unavailable.' });
    }
  });

  // Platform-admin access is checked inside SECURITY DEFINER SQL functions
  // against the authenticated user id in the transaction-local context.

  router.get('/analytics', async (req, res) => {
    try {
      const since = new Date(Date.now() - 6 * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
      res.json(await repository.analyticsSummary(req.tenant, karachiDate(), since));
    } catch (error) {
      console.error('Tenant analytics failed:', error.message);
      res.status(503).json({ error: 'Analytics are temporarily unavailable.' });
    }
  });

  router.get('/platform-admin/payments', async (req, res) => {
    try {
      const payments = await repository.platformListPendingPayments(req.tenant);
      res.json({ payments });
    } catch (error) {
      const forbidden = error.code === '42501';
      res.status(forbidden ? 403 : 503).json({
        error: forbidden ? 'Platform-admin permission required.' : 'Payment queue is temporarily unavailable.'
      });
    }
  });

  router.get('/platform-admin/payments/:id/screenshot', async (req, res) => {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid payment ID.' });
    try {
      const screenshot = await repository.platformPaymentScreenshot(req.tenant, req.params.id);
      if (!screenshot) return res.status(404).json({ error: 'Payment screenshot not found.' });
      const match = screenshot.match(/^data:(image[/](?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
      if (!match || Buffer.from(match[2], 'base64').length > 2 * 1024 * 1024) {
        return res.status(422).json({ error: 'Stored payment screenshot is invalid.' });
      }
      res.setHeader('Content-Type', match[1]);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(Buffer.from(match[2], 'base64'));
    } catch (error) {
      const forbidden = error.code === '42501';
      res.status(forbidden ? 403 : 503).json({
        error: forbidden ? 'Platform-admin permission required.' : 'Payment screenshot is unavailable.'
      });
    }
  });

  router.post('/platform-admin/payments/:id/decision', async (req, res) => {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid payment ID.' });
    const decision = String(req.body?.decision || '').toLowerCase();
    const reason = String(req.body?.reason || '').trim();
    if (!['approved', 'rejected'].includes(decision)) return res.status(400).json({ error: 'Choose approve or reject.' });
    if (decision === 'rejected' && !reason) return res.status(400).json({ error: 'A rejection reason is required.' });
    if (reason.length > 500) return res.status(400).json({ error: 'Reason must be 500 characters or fewer.' });
    try {
      const result = await repository.platformDecidePayment(req.tenant, req.params.id, decision, reason);
      if (!result) return res.status(404).json({ error: 'Payment not found.' });
      res.json({
        ok: true,
        payment: result,
        notification: {
          channel: 'manual_whatsapp',
          message: decision === 'approved'
            ? 'Your Slim Smart payment has been approved. Your ' + result.plan + ' plan is now active for 30 days.'
            : 'Your Slim Smart payment was not approved. Reason: ' + reason
        }
      });
    } catch (error) {
      const status = error.code === '42501' ? 403
        : error.code === 'P0002' ? 404
        : error.code === '55000' ? 409
        : error.code === '22023' ? 400 : 503;
      res.status(status).json({
        error: error.code === '42501' ? 'Platform-admin permission required. Self-approval is prohibited.'
          : error.code === 'P0002' ? 'Payment not found.'
          : error.code === '55000' ? 'This payment has already been decided.'
          : error.code === '22023' ? 'Payment proof or a valid rejection reason is required.'
          : 'Payment decision could not be saved.'
      });
    }
  });

  router.get('/platform-admin/payments/:id/audit', async (req, res) => {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(req.params.id)) return res.status(400).json({ error: 'Invalid payment ID.' });
    try {
      const audit = await repository.platformPaymentAudit(req.tenant, req.params.id);
      res.json({ audit });
    } catch (error) {
      const forbidden = error.code === '42501';
      res.status(forbidden ? 403 : 503).json({
        error: forbidden ? 'Platform-admin permission required.' : 'Payment audit is unavailable.'
      });
    }
  });

  router.get('/contacts', async (req, res) => {
    try { res.json(await repository.listContacts(req.tenant, Number(req.query.limit) || 500)); }
    catch (e) { console.error(e); res.status(503).json({ error: 'Contacts are temporarily unavailable.' }); }
  });

  router.post('/contacts', async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    if (!PHONE_RE.test(phone)) return res.status(400).json({ error: 'Enter a valid Pakistani mobile number.' });
    const name = String(req.body?.name || '').trim();
    const city = String(req.body?.city || '').trim();
    const offer = String(req.body?.offer || '').trim();
    if ([name, city, offer].some(x => x.length > 200)) return res.status(400).json({ error: 'Contact fields must be 200 characters or fewer.' });
    if (req.body?.consent !== true) return res.status(400).json({ error: 'Record explicit customer opt-in before saving a marketing contact.' });
    try {
      const contact = await repository.upsertContact(req.tenant, { id: 'c-' + crypto.randomUUID(), phone, name, city, offer, consent: true });
      res.status(201).json({ ok: true, contact });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Contact could not be saved.' }); }
  });

  router.delete('/contacts/:id', async (req, res) => {
    try {
      const deleted = await repository.deleteContact(req.tenant, req.params.id);
      res.status(deleted ? 200 : 404).json(deleted ? { ok: true } : { error: 'Contact not found.' });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Contact could not be deleted.' }); }
  });

  router.get('/templates', async (req, res) => {
    try { res.json(await repository.listTemplates(req.tenant)); }
    catch (e) { console.error(e); res.status(503).json({ error: 'Templates are temporarily unavailable.' }); }
  });

  router.post('/templates', async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const body = String(req.body?.body || '').trim();
    const category = String(req.body?.category || 'Promo').trim();
    if (!name || name.length > 100 || !body || body.length > 5000 || category.length > 50) {
      return res.status(400).json({ error: 'Provide a template name (max 100), message (max 5,000) and category (max 50).' });
    }
    try {
      const template = await repository.saveTemplate(req.tenant, {
        id: String(req.body?.id || 'tpl-' + crypto.randomUUID()),
        name, body, category
      });
      if (!template) return res.status(409).json({ error: 'Template ID is already in use by another workspace.' });
      res.status(201).json({ ok: true, template });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Template could not be saved.' }); }
  });

  router.delete('/templates/:id', async (req, res) => {
    try {
      const deleted = await repository.deleteTemplate(req.tenant, req.params.id);
      res.status(deleted ? 200 : 404).json(deleted ? { ok: true } : { error: 'Template not found.' });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Template could not be deleted.' }); }
  });

  router.get('/messages', async (req, res) => {
    try { res.json(await repository.listMessages(req.tenant, Number(req.query.limit) || 100)); }
    catch (e) { console.error(e); res.status(503).json({ error: 'Messages are temporarily unavailable.' }); }
  });

  router.post('/messages/prepare', async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    const body = String(req.body?.body || '').trim();
    if (!PHONE_RE.test(phone)) return res.status(400).json({ error: 'Enter a valid Pakistani mobile number.' });
    if (!body || body.length > 5000) return res.status(400).json({ error: 'Message must contain 1–5,000 characters.' });
    if (req.body?.optInConfirmed !== true) return res.status(403).json({ error: 'Marketing messages require explicit opt-in confirmation.' });
    try {
      const contact = await repository.findConsentedContactByPhone(req.tenant, phone);
      if (!contact) return res.status(403).json({ error: 'This number is not recorded as opted in for marketing.' });
      const subscription = subscriptionAccess(await repository.getSubscription(req.tenant));
      if (!subscription.allowed) return res.status(402).json({ error: 'Subscription expired. Renew your plan to continue.' });
      const used = await repository.getDailyMessageCount(req.tenant, karachiDate());
      if (subscription.limit !== Infinity && used >= subscription.limit) return res.status(429).json({ error: 'Daily message limit reached.' });
      const message = await repository.createMessage(req.tenant, {
        id: 'm-' + crypto.randomUUID(), contactId: contact.id,
        templateId: req.body?.templateId || null, phone, body, messageDate: karachiDate()
      });
      res.status(201).json({
        ok: true, message,
        url: 'https://wa.me/' + phone + '?text=' + encodeURIComponent(body),
        note: 'Review the message and press Send manually in WhatsApp. Delivery and read status are not available through wa.me.'
      });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Message could not be prepared.' }); }
  });

  router.post('/messages/:id/confirm-opened', async (req, res) => {
    try {
      const result = await repository.confirmMessage(req.tenant, req.params.id, karachiDate());
      if (result.error === 'subscription_missing' || result.error === 'subscription_expired') {
        return res.status(402).json({ error: 'Subscription is not active. Renew your plan to continue.' });
      }
      if (result.error === 'daily_limit') return res.status(429).json({ error: 'Daily message limit reached.' });
      if (result.error) return res.status(409).json({ error: 'Message not found or already confirmed.' });
      res.json({ ok: true, message: result.message });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Message confirmation failed.' }); }
  });

  router.get('/settings', async (req, res) => {
    try {
      const result = await repository.getSettings(req.tenant);
      res.json(result?.settings || {});
    } catch (e) { console.error(e); res.status(503).json({ error: 'Settings are temporarily unavailable.' }); }
  });

  router.put('/settings', ownerOrAdmin, async (req, res) => {
    const patch = {};
    for (const key of ALLOWED_SETTINGS) if (req.body?.[key] !== undefined) patch[key] = req.body[key];
    if (patch.autoReplyEnabled === true) return res.status(400).json({ error: 'Auto-reply requires an official WhatsApp Business API and inbound webhook.' });
    if (patch.businessName !== undefined && (typeof patch.businessName !== 'string' || patch.businessName.trim().length > 100)) return res.status(400).json({ error: 'Business name must be 1–100 characters.' });
    if (patch.defaultMessage !== undefined && (typeof patch.defaultMessage !== 'string' || patch.defaultMessage.length > 5000)) return res.status(400).json({ error: 'Default message is too long.' });
    try { res.json({ ok: true, ...(await repository.updateSettings(req.tenant, patch)) }); }
    catch (e) { console.error(e); res.status(503).json({ error: 'Settings could not be saved.' }); }
  });

  router.get('/subscription', async (req, res) => {
    try {
      const [subscription, payments] = await Promise.all([
        repository.getSubscription(req.tenant), repository.listPayments(req.tenant)
      ]);
      res.json({
        subscription,
        payments,
        plans: [
          { id: 'FREE', name: 'Free Trial', price: 0, limit: '50/day' },
          { id: 'PRO', name: 'Pro', price: 7000, limit: '800/day' },
          { id: 'BUSINESS', name: 'Business', price: 10000, limit: 'Unlimited', users: 3 }
        ]
      });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Subscription information is unavailable.' }); }
  });

  router.post('/payments', ownerOrAdmin, async (req, res) => {
    const plan = String(req.body?.plan || '').toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(PLANS, plan)) return res.status(400).json({ error: 'Choose a valid paid plan.' });
    const screenshot = String(req.body?.screenshot || '');
    if (!screenshot || screenshot.length > 2800000 || !/^data:image\/(png|jpeg|webp);base64,/.test(screenshot)) {
      return res.status(400).json({ error: 'Upload a PNG/JPG/WEBP screenshot under 2 MB.' });
    }
    try {
      const payment = await repository.createPayment(req.tenant, {
        id: 'p-' + crypto.randomUUID(), plan, amount: PLANS[plan], screenshotData: screenshot
      });
      res.status(201).json({ ok: true, payment });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Payment submission failed.' }); }
  });


  router.get('/users', ownerOrAdmin, async (req, res) => {
    try {
      const users = await repository.listUsers(req.tenant);
      const subscription = await repository.getSubscription(req.tenant);
      const access = subscriptionAccess(subscription);
      res.json({ users, limit: access.maxUsers, plan: subscription?.plan || 'FREE', active: access.allowed });
    } catch (error) {
      console.error('Tenant users lookup failed:', error.message);
      res.status(503).json({ error: 'Workspace users are temporarily unavailable.' });
    }
  });

  router.post('/users', ownerOrAdmin, async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (name.length < 1 || name.length > 100 || !/^[a-z0-9._-]{3,40}$/.test(username)) {
      return res.status(400).json({ error: 'Enter a name (1–100 characters) and username (3–40 letters, numbers, dots, dashes or underscores).' });
    }
    if (password.length < 12 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
      return res.status(400).json({ error: 'Password must be 12+ characters with uppercase, lowercase and a number.' });
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = salt + ':' + crypto.scryptSync(password, salt, 64).toString('hex');
    try {
      const user = await repository.createUser(req.tenant, {
        id: 'u-' + crypto.randomUUID(), name, username, passwordHash
      });
      res.status(201).json({ ok: true, user });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'That username is already registered.' });
      if (error.code === 'PLAN_REQUIRES_BUSINESS') return res.status(403).json({ error: 'The Business plan is required to add users.' });
      if (error.code === 'USER_LIMIT_REACHED') return res.status(409).json({ error: 'Business plan allows a maximum of 3 active users.' });
      console.error('Tenant user creation failed:', error.message);
      res.status(503).json({ error: 'User could not be created.' });
    }
  });

  router.delete('/users/:id', ownerOrAdmin, async (req, res) => {
    try {
      const removed = await repository.deleteUser(req.tenant, req.params.id);
      res.status(removed ? 200 : 404).json(removed ? { ok: true } : { error: 'User not found or cannot be removed.' });
    } catch (error) {
      console.error('Tenant user removal failed:', error.message);
      res.status(503).json({ error: 'User could not be removed.' });
    }
  });

  router.use((error, _req, res, _next) => {
    console.error('Tenant API error:', error);
    res.status(500).json({ error: 'Unexpected tenant API error.' });
  });

  return router;
}

module.exports = { createTenantBusinessRouter, normalizePhone, subscriptionAccess };
