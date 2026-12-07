# Slim Smart — WhatsApp Sender

Production-ready, **single-send only** WhatsApp sender for **Slim Smart**, powered by the
Evolution API, with an admin control panel, anti-ban protection, a consent-first flow,
smart auto-replies, scheduling, templates, and a live analytics dashboard.

## Tabs
Send · Templates · Consent Dashboard · Schedule · Settings · Analytics

Analytics includes KPI cards with trend indicators, animated line / bar / donut charts
with hover tooltips, a sortable + filterable message log, and date-range / segment
filters that refresh every view. Dark mode toggle included. Fully responsive.

## Strict rules enforced in `server.js` (`guardedSend` — no route bypasses it)
1. **No bulk** — arrays, comma lists or multiple numbers are rejected (`400`). One number per request.
2. **Admin control** — limits/delays/working-hours in `data/settings.json`, re-read on every
   request so `POST /api/settings` applies instantly. Pause/Resume, Take Over, Reset counters.
3. **Anti-ban** — serial queue, random delay (default 15–30s) before every send, max 1 message
   per number per day, warm-up cap (default 50/day for first 3 days), blocked numbers never contacted.
4. **Rate limiting** from settings (default 10/min, 200/hour, 1000/day).
5. **Working hours** from settings (default 09:00–18:00, `Asia/Karachi`).
6. **Consent first** — first message is the consent text **with the Slim Smart promotion
   picture** (`public/assets/slim-smart-promo.jpg`). YES → consented + welcome/order link.
   NO/STOP → blocked forever + sorry message. No reply → no second message is ever sent.
   Stored in `data/consented.json` (daily backup in `data/backups/`).
7. **Auto-replies** via webhook: YES / NO / STOP / PRICE / ORDER.
8. **Order tracking** — YES, Orders, Blocked, Sent, Delivered, Pending shown as KPIs.

> Demo delivery: with no Evolution keys set, the full rule engine, queue, consent flow and
> analytics run live and sends are marked `sent` in simulated mode. Set the keys below and
> the same code sends real WhatsApp messages — nothing else changes.

## Run locally
```bash
npm install
npm start          # http://localhost:3000
```

## Evolution API setup (Render)
1. Deploy Evolution API on Render (Docker image `evoapicloud/evolution-api` or the
   `atendai/evolution-api` blueprint), with Postgres + Redis services.
2. Set on the Evolution service: `AUTHENTICATION_API_KEY=<your-key>`,
   `SERVER_URL=https://<your-evolution>.onrender.com`.
3. Create an instance: `POST /instance/create` (apikey header) with
   `{"instanceName":"slim-smart","qrcode":true,"integration":"WHATSAPP-BAILEYS"}`,
   scan the QR with the Slim Smart WhatsApp number.
4. Point its webhook to `https://<this-app>/webhook/evolution` (event `MESSAGES_UPSERT`).

## Deploy this app
**Render (recommended for the backend — keeps the queue/scheduler running):**
New Web Service → build `npm install`, start `npm start`, env vars from `.env.example`
(`EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE=slim-smart`, `PROMO_IMAGE_URL`).

**Vercel (frontend + API):** `vercel.json` + `api/index.js` are included — import the repo
in Vercel, set the same env vars. Note: Vercel's filesystem is ephemeral and serverless
timeouts pause the 30s scheduler, so Render is preferred for scheduled sends; on Vercel the
JSON stores reset on redeploy — swap `data/*.json` for a database for multi-instance use.

## API
`GET/POST /api/settings` · `POST /api/pause` · `POST /api/resume` · `POST /api/takeover` ·
`POST /api/reset-counters` · `POST /api/send-consent` · `POST /api/send` (single only) ·
`GET/POST/DELETE /api/templates` · `GET /api/consent?status=&q=` · `GET/POST/DELETE /api/schedule(s)` ·
`GET /api/analytics?from=&to=&segment=` · `POST /webhook/evolution` · `POST /api/simulate-reply` · `GET /api/health`
