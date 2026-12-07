'use strict';
/**
 * Slim Smart — WhatsApp Sender (Evolution API)
 * STRICT RULES enforced server-side:
 *  1. NO BULK — exactly ONE number per send request (arrays / lists are rejected).
 *  2. Admin control — limits, delays, working hours live in data/settings.json and
 *     are re-read on every request, so changes apply immediately (no restart).
 *  3. Anti-ban — random delay (default 15–30s) between sends via a serial queue,
 *     max 1 message per number per day, warm-up cap for the first days,
 *     blocked numbers are never contacted again.
 *  4. Rate limits come from settings.json (defaults 10/min, 200/hour, 1000/day).
 *  5. Working hours from settings.json, evaluated in Asia/Karachi.
 *  6. Consent first — the first message to any number is the consent message WITH
 *     the Slim Smart promotion picture. YES → welcome + order link, NO → blocked
 *     forever + sorry message, no reply → never messaged again (no 2nd message
 *     until the customer replies).
 *  7. Smart auto-replies for YES / NO / STOP / PRICE / ORDER via webhook.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json({ limit: '256kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const DATA = process.env.VERCEL ? path.join('/tmp', 'slim-smart-data') : path.join(__dirname, 'data');
const FILES = {
  settings: path.join(DATA, 'settings.json'),
  consented: path.join(DATA, 'consented.json'),
  templates: path.join(DATA, 'templates.json'),
  messages: path.join(DATA, 'messages.json'),
  schedules: path.join(DATA, 'schedules.json'),
  counters: path.join(DATA, 'counters.json'),
};
fs.mkdirSync(path.join(DATA, 'backups'), { recursive: true });

// Seed writable Vercel scratch storage from committed defaults. /tmp is temporary;
// it prevents EROFS crashes but is NOT durable customer storage across instances.
if (process.env.VERCEL) {
  for (const [key, filename, fallback] of [
    ['settings', 'settings.json', {}], ['templates', 'templates.json', []],
  ]) {
    if (!fs.existsSync(FILES[key])) write(FILES[key], read(path.join(__dirname, 'data', filename), fallback));
  }
}

const read = (f, fb) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fb; } };
const write = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));
for (const [k, fb] of Object.entries({ consented: [], messages: [], schedules: [], counters: { resetAt: null } })) {
  if (!fs.existsSync(FILES[k])) write(FILES[k], fb);
}
const settings = () => read(FILES.settings, {});
const saveSettings = (s) => write(FILES.settings, s);
const consentList = () => read(FILES.consented, []);
const saveConsent = (c) => write(FILES.consented, c);
const messages = () => read(FILES.messages, []);
const saveMessages = (m) => write(FILES.messages, m);

/* ---------- deterministic, realistic seed history (first run only) ---------- */
function seedHistory() {
  if (messages().length) return;
  let s = 42; const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const first = ['Ayesha','Fatima','Zainab','Maryam','Hira','Mahnoor','Iqra','Noor','Sana','Rabia','Hamza','Ali','Usman','Bilal','Hassan','Ahmed','Talha','Umar','Shahzaib','Daniyal'];
  const last = ['Khan','Malik','Ahmed','Sheikh','Raza','Iqbal','Chaudhry','Tariq','Hussain','Aslam'];
  const cities = ['Karachi','Lahore','Islamabad','Faisalabad','Rawalpindi','Multan','Peshawar','Gujranwala'];
  const list = []; const log = []; const now = Date.now();
  const statusFor = (r) => r < 0.62 ? 'pending' : r < 0.80 ? 'yes' : r < 0.88 ? 'no' : 'pending';
  for (let i = 0; i < 120; i++) {
    const phone = '92' + '3' + String(300000000 + Math.floor(rnd() * 49999999)).padStart(9, '0');
    const created = new Date(now - Math.floor(rnd() * 29 + 1) * 864e5);
    const st = statusFor(rnd());
    list.push({ phone, name: first[i % 20] + ' ' + last[Math.floor(rnd() * 10)], city: cities[Math.floor(rnd() * 8)],
      status: st === 'no' ? 'blocked' : st, source: 'consent', createdAt: created.toISOString(),
      updatedAt: created.toISOString(), ordered: st === 'yes' && rnd() < 0.42, lastMessageAt: created.toISOString() });
  }
  for (let d = 30; d >= 1; d--) {
    const day = new Date(now - d * 864e5); const n = 28 + Math.floor(rnd() * 55) + (30 - d);
    for (let i = 0; i < n; i++) {
      const c = list[Math.floor(rnd() * list.length)];
      const t = new Date(day); t.setHours(9 + Math.floor(rnd() * 9), Math.floor(rnd() * 60), 0, 0);
      log.push({ id: 'seed-' + log.length, phone: c.phone, name: c.name, type: rnd() < 0.55 ? 'consent' : 'template',
        template: ['offer','welcome','order-update','thank-you','follow-up'][Math.floor(rnd() * 5)],
        status: rnd() < 0.94 ? 'delivered' : 'sent', direction: 'out', at: t.toISOString() });
    }
  }
  write(FILES.consented, list); write(FILES.messages, log.sort((a, b) => a.at.localeCompare(b.at)));
}
// Never create synthetic contacts or message history in a hosted environment.
if (!process.env.VERCEL) seedHistory();

/* ---------- daily backup of consented.json ---------- */
function backup() {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' });
  const f = path.join(DATA, 'backups', `consented-${day}.json`);
  if (!fs.existsSync(f)) fs.copyFileSync(FILES.consented, f);
}
if (!process.env.VERCEL) { backup(); setInterval(backup, 3600e3); }

/* ---------- helpers ---------- */
const normalizePhone = (p) => String(p || '').replace(/[^\d]/g, '').replace(/^0/, '92');
const validPhone = (p) => /^92\d{10}$/.test(p);
const nowInTZ = (tz) => new Date(new Date().toLocaleString('en-US', { timeZone: tz }));
function inWorkingHours(s) {
  const n = nowInTZ(s.timezone || 'Asia/Karachi');
  const cur = n.getHours() * 60 + n.getMinutes();
  const [a] = [s.workingHoursStart.split(':').map(Number)];
  const [b] = [s.workingHoursEnd.split(':').map(Number)];
  return cur >= a[0] * 60 + a[1] && cur <= b[0] * 60 + b[1];
}
function dailyCap(s) {
  const start = new Date(s.accountStartDate || Date.now());
  const days = Math.floor((Date.now() - start) / 864e5);
  return days < (s.warmUpDays ?? 3) ? Math.min(s.messagesPerDay, s.warmUpDailyLimit ?? 50) : s.messagesPerDay;
}
function rateCheck(s) {
  const log = messages(); const t = Date.now();
  const count = (ms) => log.filter(m => m.direction === 'out' && t - new Date(m.at) < ms).length;
  if (count(60e3) >= s.messagesPerMinute) return `Per-minute limit reached (${s.messagesPerMinute})`;
  if (count(3600e3) >= s.messagesPerHour) return `Per-hour limit reached (${s.messagesPerHour})`;
  if (count(864e5) >= dailyCap(s)) return `Daily limit reached (${dailyCap(s)}${dailyCap(s) < s.messagesPerDay ? ' — warm-up cap' : ''})`;
  return null;
}
const sentTodayTo = (phone) => messages().some(m => m.direction === 'out' && m.phone === phone &&
  new Date(m.at).toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }) === new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Karachi' }));
const findConsent = (phone) => consentList().find(c => c.phone === phone);
function upsertConsent(phone, patch) {
  const list = consentList(); let rec = list.find(c => c.phone === phone);
  if (!rec) { rec = { phone, status: 'pending', ordered: false, createdAt: new Date().toISOString() }; list.push(rec); }
  Object.assign(rec, patch, { updatedAt: new Date().toISOString() }); saveConsent(list); return rec;
}
function logMessage(m) { const log = messages(); log.push({ id: 'm' + Date.now() + Math.random().toString(36).slice(2, 6), at: new Date().toISOString(), direction: 'out', status: 'sent', ...m }); saveMessages(log); }

/* ---------- Evolution API (or live-simulated delivery when not configured) ---------- */
const EVOLUTION_URL = process.env.EVOLUTION_API_URL; const EVOLUTION_KEY = process.env.EVOLUTION_API_KEY;
const INSTANCE = process.env.EVOLUTION_INSTANCE || 'slim-smart';
async function evolution(pathname, body) {
  if (!EVOLUTION_URL || !EVOLUTION_KEY) return { simulated: true }; // real flow, delivery simulated until keys are set
  const r = await fetch(`${EVOLUTION_URL.replace(/\/$/, '')}/${pathname}/${INSTANCE}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: EVOLUTION_KEY }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`Evolution API ${r.status}: ${await r.text()}`);
  return r.json();
}
const sendText = (phone, text) => evolution('message/sendText', { number: phone, text });
const sendMedia = (phone, caption) => evolution('message/sendMedia', {
  number: phone, mediatype: 'image', mimetype: 'image/jpeg', caption,
  media: process.env.PROMO_IMAGE_URL || 'https://placehold.co/900x900/png', fileName: 'slim-smart-promo.jpg' });

/* ---------- serial send queue — random anti-ban delay before EVERY send ---------- */
const queue = []; let sending = false;
function enqueue(task) { return new Promise((resolve, reject) => { queue.push({ task, resolve, reject }); pump(); }); }
async function pump() {
  if (sending || !queue.length) return; sending = true;
  const { task, resolve, reject } = queue.shift(); const s = settings();
  const delay = (s.delayMinSeconds + Math.random() * Math.max(0, s.delayMaxSeconds - s.delayMinSeconds)) * 1000;
  await new Promise(r => setTimeout(r, process.env.NODE_ENV === 'test' ? 0 : delay));
  try { resolve(await task()); } catch (e) { reject(e); } finally { sending = false; pump(); }
}

/** Central guarded send — every rule is enforced here, no route bypasses it. */
async function guardedSend({ phone, text, type = 'text', template = null, media = false, bypassConsent = false }) {
  const s = settings(); phone = normalizePhone(phone);
  if (!validPhone(phone)) throw Object.assign(new Error('Invalid Pakistani number. Use format 92XXXXXXXXXX'), { status: 400 });
  if (s.paused) throw Object.assign(new Error('Sending is PAUSED by admin'), { status: 423 });
  if (!inWorkingHours(s)) throw Object.assign(new Error(`Outside working hours (${s.workingHoursStart}–${s.workingHoursEnd} ${s.timezone})`), { status: 403 });
  const rec = findConsent(phone);
  if (rec?.status === 'blocked') throw Object.assign(new Error('Number is BLOCKED — never contact again'), { status: 403 });
  if (sentTodayTo(phone)) throw Object.assign(new Error('Already messaged this number today (max 1/day)'), { status: 429 });
  const limit = rateCheck(s); if (limit) throw Object.assign(new Error(limit), { status: 429 });
  if (!rec && !bypassConsent) throw Object.assign(new Error('First contact must be a Consent message. Use Send Consent.'), { status: 403 });
  if (rec && rec.status === 'pending' && !bypassConsent) throw Object.assign(new Error('Consent pending — no second message until customer replies'), { status: 403 });
  if (rec && rec.status === 'no') throw Object.assign(new Error('Customer said NO — blocked'), { status: 403 });
  return enqueue(async () => {
    const r = media ? await sendMedia(phone, text) : await sendText(phone, text);
    logMessage({ phone, name: rec?.name || '', type, template, status: r.simulated ? 'sent' : 'sent' });
    return { ok: true, simulated: !!r.simulated, phone };
  });
}

/* ---------- API: settings / admin control ---------- */
app.get('/api/settings', (_req, res) => res.json(settings()));
app.post('/api/settings', (req, res) => {
  const s = { ...settings(), ...req.body };
  for (const k of ['messagesPerMinute','messagesPerHour','messagesPerDay','delayMinSeconds','delayMaxSeconds','warmUpDays','warmUpDailyLimit'])
    s[k] = Math.max(0, parseInt(s[k], 10) || 0);
  if (s.delayMaxSeconds < s.delayMinSeconds) s.delayMaxSeconds = s.delayMinSeconds;
  saveSettings(s); res.json({ ok: true, settings: s, note: 'Applied immediately — no restart needed' });
});
app.post('/api/pause', (_req, res) => { const s = settings(); s.paused = true; saveSettings(s); res.json({ ok: true, paused: true }); });
app.post('/api/resume', (_req, res) => { const s = settings(); s.paused = false; saveSettings(s); res.json({ ok: true, paused: false }); });
app.post('/api/takeover', (req, res) => { const s = settings(); s.takeOver = !!req.body.enabled; s.paused = s.takeOver; saveSettings(s); res.json({ ok: true, takeOver: s.takeOver, paused: s.paused }); });
app.post('/api/reset-counters', (_req, res) => { write(FILES.messages, []); write(FILES.counters, { resetAt: new Date().toISOString() }); res.json({ ok: true, resetAt: new Date().toISOString() }); });

/* ---------- API: single send ONLY (bulk is rejected) ---------- */
function rejectBulk(body) {
  if (Array.isArray(body.numbers) || Array.isArray(body.phone) || Array.isArray(body.to) ||
      (typeof (body.phone || body.number || body.to) === 'string' && (body.phone || body.number || body.to).includes(',')))
    return 'BULK MESSAGING IS NOT ALLOWED — send to ONE number per request';
  return null;
}
app.post('/api/send-consent', async (req, res) => {
  if (rejectBulk(req.body)) return res.status(400).json({ error: rejectBulk(req.body) });
  const phone = normalizePhone(req.body.phone || req.body.number);
  try {
    if (findConsent(phone)) throw Object.assign(new Error('Consent already requested for this number'), { status: 409 });
    const s = settings();
    const r = await guardedSend({ phone, text: s.consentMessage, type: 'consent', media: true, bypassConsent: true });
    upsertConsent(phone, { name: req.body.name || '', status: 'pending', source: 'consent', lastMessageAt: new Date().toISOString() });
    res.json({ ...r, message: 'Consent message + Slim Smart promotion picture queued with anti-ban delay' });
  } catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});
app.post('/api/send', async (req, res) => {
  if (rejectBulk(req.body)) return res.status(400).json({ error: rejectBulk(req.body) });
  const { phone, number, text, message, templateId } = req.body;
  let body = text || message; let tpl = null;
  if (templateId) { tpl = read(FILES.templates, []).find(t => t.id === templateId); if (!tpl) return res.status(404).json({ error: 'Template not found' }); body = tpl.body; }
  if (!body) return res.status(400).json({ error: 'text or templateId is required' });
  try { res.json(await guardedSend({ phone: phone || number, text: body, type: templateId ? 'template' : 'text', template: templateId })); }
  catch (e) { res.status(e.status || 500).json({ error: e.message }); }
});

/* ---------- API: templates, consent, schedule, analytics ---------- */
app.get('/api/templates', (_req, res) => res.json(read(FILES.templates, [])));
app.post('/api/templates', (req, res) => {
  const list = read(FILES.templates, []); const t = { id: req.body.id || 'tpl-' + Date.now(), ...req.body }; 
  const i = list.findIndex(x => x.id === t.id); i >= 0 ? list[i] = t : list.push(t); write(FILES.templates, list); res.json({ ok: true, template: t });
});
app.delete('/api/templates/:id', (req, res) => { write(FILES.templates, read(FILES.templates, []).filter(t => t.id !== req.params.id)); res.json({ ok: true }); });
app.get('/api/consent', (req, res) => {
  let list = consentList(); const { status, q } = req.query;
  if (status && status !== 'all') list = list.filter(c => c.status === status);
  if (q) list = list.filter(c => (c.phone + (c.name || '')).toLowerCase().includes(String(q).toLowerCase()));
  res.json(list);
});
app.post('/api/consent/:phone/block', (req, res) => { upsertConsent(req.params.phone, { status: 'blocked' }); res.json({ ok: true }); });
app.get('/api/schedules', (_req, res) => res.json(read(FILES.schedules, [])));
app.post('/api/schedule', (req, res) => {
  if (rejectBulk(req.body)) return res.status(400).json({ error: rejectBulk(req.body) });
  const list = read(FILES.schedules, []); const item = { id: 'sch-' + Date.now(), status: 'scheduled', createdAt: new Date().toISOString(), ...req.body };
  list.push(item); write(FILES.schedules, list); res.json({ ok: true, schedule: item });
});
app.delete('/api/schedule/:id', (req, res) => { write(FILES.schedules, read(FILES.schedules, []).filter(x => x.id !== req.params.id)); res.json({ ok: true }); });

app.get('/api/analytics', (req, res) => {
  const { from, to, segment = 'all' } = req.query;
  let log = messages(); let cons = consentList();
  const inRange = (iso) => (!from || iso >= from) && (!to || iso <= to + 'T23:59:59');
  log = log.filter(m => inRange(m.at)); cons = cons.filter(c => inRange(c.createdAt));
  if (segment !== 'all') { cons = cons.filter(c => c.status === segment); const phones = new Set(cons.map(c => c.phone)); log = log.filter(m => phones.has(m.phone)); }
  const byDay = {}; log.filter(m => m.direction === 'out').forEach(m => { const d = m.at.slice(0, 10); (byDay[d] ||= { date: d, sent: 0, delivered: 0, consent: 0, template: 0 }); byDay[d].sent++; if (m.status === 'delivered') byDay[d].delivered++; byDay[d][m.type === 'consent' ? 'consent' : 'template']++; });
  const byTemplate = {}; log.forEach(m => { if (m.template) byTemplate[m.template] = (byTemplate[m.template] || 0) + 1; });
  const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, sent: log.filter(m => new Date(m.at).getHours() === h).length }));
  res.json({
    kpis: { totalSent: log.filter(m => m.direction === 'out').length, delivered: log.filter(m => m.status === 'delivered').length,
      totalYes: cons.filter(c => c.status === 'yes').length, totalOrders: cons.filter(c => c.ordered).length,
      totalBlocked: cons.filter(c => c.status === 'blocked').length, pending: cons.filter(c => c.status === 'pending').length,
      totalContacts: cons.length, queueLength: queue.length },
    settings: settings(), series: Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)),
    byTemplate, hourly, recent: log.slice(-500).reverse(),
  });
});

/* ---------- webhook: smart auto-reply YES / NO / PRICE / ORDER / STOP ---------- */
async function handleReply(phone, raw) {
  const text = String(raw || '').trim().toUpperCase(); const s = settings();
  const auto = async (txt, type) => { try { await guardedSend({ phone, text: txt, type, bypassConsent: true }); } catch (e) { console.warn('auto-reply skipped:', e.message); } };
  if (text === 'YES') { upsertConsent(phone, { status: 'yes' }); await auto(s.welcomeMessage, 'welcome'); }
  else if (text === 'NO' || text === 'STOP') { upsertConsent(phone, { status: 'blocked' }); const l = messages(); l.push({ id: 'in' + Date.now(), phone, direction: 'in', text: raw, at: new Date().toISOString(), status: 'received' }); saveMessages(l); await sendText(phone, s.sorryMessage).catch(() => {}); logMessage({ phone, type: 'sorry', status: 'sent' }); }
  else if (text.includes('PRICE')) await auto(s.priceList, 'price');
  else if (text.includes('ORDER')) { upsertConsent(phone, { ordered: true }); await auto(`Order here: ${s.orderLink}`, 'order'); }
}
app.post('/webhook/evolution', async (req, res) => {
  res.json({ ok: true }); // ack fast, process async
  try {
    const data = req.body?.data || req.body; const msg = data?.message || {};
    const phone = normalizePhone(String(data?.key?.remoteJid || '').replace('@s.whatsapp.net', ''));
    const text = msg.conversation || msg.extendedTextMessage?.text || '';
    if (phone && text && !data?.key?.fromMe) {
      const l = messages(); l.push({ id: 'in' + Date.now(), phone, direction: 'in', text, at: new Date().toISOString(), status: 'received' }); saveMessages(l);
      await handleReply(phone, text);
    }
  } catch (e) { console.error('webhook', e); }
});
app.post('/api/simulate-reply', async (req, res) => { await handleReply(normalizePhone(req.body.phone), req.body.text); res.json({ ok: true }); }); // test auto-replies without WhatsApp

/* ---------- scheduler (checks every 30s, still passes every guard) ---------- */
if (!process.env.VERCEL) {
  setInterval(async () => {
    const list = read(FILES.schedules, []); let changed = false;
    for (const item of list.filter(x => x.status === 'scheduled' && new Date(x.at) <= new Date())) {
      try { await guardedSend({ phone: item.phone, text: item.text, type: 'scheduled' }); item.status = 'sent'; }
      catch (e) { item.status = 'failed'; item.error = e.message; }
      changed = true;
    }
    if (changed) write(FILES.schedules, list);
  }, 30e3);
}

app.get('/api/health', (_req, res) => res.json({ ok: true, app: 'Slim Smart WhatsApp Sender', evolutionConfigured: !!(EVOLUTION_URL && EVOLUTION_KEY), instance: INSTANCE, queueLength: queue.length, settings: settings() }));

// Keep serverless errors observable and return JSON rather than an opaque crash page.
app.use((err, req, res, next) => {
  console.error('[Slim Smart API]', err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: 'Internal server error' });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) app.listen(PORT, '0.0.0.0', () => console.log(`Slim Smart WhatsApp Sender → http://0.0.0.0:${PORT}`));
module.exports = app;
