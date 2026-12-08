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
  if (!subscription) return { allowed: false, error: 'subscription_missing', limit: 0 };
  const plan = String(subscription.plan || 'FREE').toUpperCase();
  const start = subscription.trial_started_at ? new Date(subscription.trial_started_at).getTime() : now;
  const daysLeft = Math.max(0, 3 - Math.floor((now - (Number.isFinite(start) ? start : now)) / 86400000));
  const paidExpired = plan !== 'FREE' && subscription.expires_at && now > new Date(subscription.expires_at).getTime();
  const trialExpired = plan === 'FREE' && daysLeft === 0;
  const expired = subscription.status === 'expired' || !!paidExpired || trialExpired;
  return { allowed: !expired, error: expired ? 'subscription_expired' : null, limit: plan === 'BUSINESS' ? Infinity : plan === 'PRO' ? 800 : 50, daysLeft };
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
    if (screenshot.length > 2800000 || (screenshot && !/^data:image\/(png|jpeg|webp);base64,/.test(screenshot))) {
      return res.status(400).json({ error: 'Upload a PNG/JPG/WEBP screenshot under 2 MB.' });
    }
    try {
      const payment = await repository.createPayment(req.tenant, {
        id: 'p-' + crypto.randomUUID(), plan, amount: PLANS[plan], screenshotData: screenshot
      });
      res.status(201).json({ ok: true, payment });
    } catch (e) { console.error(e); res.status(503).json({ error: 'Payment submission failed.' }); }
  });

  router.use((error, _req, res, _next) => {
    console.error('Tenant API error:', error);
    res.status(500).json({ error: 'Unexpected tenant API error.' });
  });

  return router;
}

module.exports = { createTenantBusinessRouter, normalizePhone };
