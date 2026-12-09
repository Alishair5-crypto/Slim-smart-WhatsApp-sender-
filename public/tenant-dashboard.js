'use strict';
const $ = (s) => document.querySelector(s);
let toastTimer;
async function api(path, method = 'GET', body) {
  const response = await fetch(path, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(data.error || 'Request failed'); error.status = response.status; throw error; }
  return data;
}
function toast(message) { const el = $('#toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3000); }
function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])); }
function showError(message) { const el = $('#error-banner'); el.textContent = message; el.classList.remove('hidden'); }
async function loadDashboard() {
  const [me, data] = await Promise.all([api('/api/tenant/me'), api('/api/tenant/v1/dashboard')]);
  $('#org-name').textContent = me.organization?.name || 'Your workspace';
  $('#user-line').textContent = (me.user?.name || me.user?.username || 'Member') + ' · ' + (me.user?.role || 'user');
  $('#total-sent').textContent = data.totalSent.toLocaleString();
  $('#today-sent').textContent = data.todaySent.toLocaleString();
  $('#templates-count').textContent = data.templatesCount.toLocaleString();
  $('#active-plan').textContent = data.activePlan;
  $('#plan-status').textContent = data.subscriptionStatus;
  $('#daily-limit').textContent = data.dailyLimit === 'Unlimited' ? 'Unlimited daily quota' : 'of ' + data.dailyLimit + ' daily';
  const counts = data.last7Days || [];
  const byDate = new Map(counts.map(x => [x.date, Number(x.count)]));
  const dates = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(); d.setDate(d.getDate() - offset);
    dates.push(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(d));
  }
  const max = Math.max(1, ...dates.map(d => byDate.get(d) || 0));
  $('#chart').innerHTML = dates.map(date => {
    const count = byDate.get(date) || 0;
    const label = date.slice(5);
    return '<div class="bar"><b>' + count + '</b><div class="bar-fill" style="height:' + Math.max(3, count / max * 125) + 'px"></div><span>' + label + '</span></div>';
  }).join('');
  $('#login').classList.add('hidden'); $('#workspace').classList.remove('hidden');
  try { await loadPayments(); } catch (error) { if (error.status !== 403) showError(error.message); }
}
async function loadPayments() {
  const data = await api('/api/tenant/v1/platform-admin/payments');
  $('#platform-admin').classList.remove('hidden');
  $('#payments-list').innerHTML = data.payments.length ? data.payments.map(p =>
    '<article class="payment"><div><h3>' + escapeHtml(p.organization_name) + ' · ' + escapeHtml(p.plan) + '</h3><p>Rs. ' + Number(p.amount_pkr).toLocaleString() + ' · Submitted by ' + escapeHtml(p.submitter_name || p.submitted_by) + '</p><p>' + new Date(p.created_at).toLocaleString() + (p.has_screenshot ? ' · Screenshot attached' : ' · No screenshot') + '</p><div class="payment-actions"><a target="_blank" rel="noopener" href="/api/tenant/v1/platform-admin/payments/' + encodeURIComponent(p.payment_id) + '/screenshot">View proof</a><button class="approve" data-decision="approved" data-id="' + escapeHtml(p.payment_id) + '">Approve</button><button class="reject" data-decision="rejected" data-id="' + escapeHtml(p.payment_id) + '">Reject</button><button data-audit="' + escapeHtml(p.payment_id) + '">Audit</button></div></div></article>'
  ).join('') : '<p class="muted">No pending payments.</p>';
}
$('#login-form').addEventListener('submit', async event => {
  event.preventDefault(); $('#login-error').textContent = '';
  try { await api('/api/tenant/login', 'POST', { username: $('#username').value, password: $('#password').value }); await loadDashboard(); }
  catch (error) { $('#login-error').textContent = error.message; }
});
$('#logout').addEventListener('click', async () => { await api('/api/tenant/logout', 'POST', {}); $('#workspace').classList.add('hidden'); $('#login').classList.remove('hidden'); });
$('#refresh-payments').addEventListener('click', () => loadPayments().catch(error => toast(error.message)));
$('#payments-list').addEventListener('click', async event => {
  const decisionButton = event.target.closest('[data-decision]');
  const auditButton = event.target.closest('[data-audit]');
  if (decisionButton) {
    const decision = decisionButton.dataset.decision;
    const reason = decision === 'rejected' ? prompt('Enter the rejection reason (required):') : '';
    if (decision === 'rejected' && !reason?.trim()) return;
    if (!confirm('Confirm ' + decision + ' for this payment?')) return;
    try {
      const result = await api('/api/tenant/v1/platform-admin/payments/' + encodeURIComponent(decisionButton.dataset.id) + '/decision', 'POST', { decision, reason });
      toast('Payment ' + decision + '. Notification text is ready to copy.');
      if (result.notification?.message) {
        const copy = document.createElement('button'); copy.className = 'btn ghost'; copy.textContent = 'Copy customer notification';
        copy.onclick = () => navigator.clipboard.writeText(result.notification.message).then(() => toast('Notification copied')).catch(() => toast(result.notification.message));
        decisionButton.closest('.payment').appendChild(copy);
      }
      await loadPayments();
    } catch (error) { toast(error.message); }
  }
  if (auditButton) {
    try {
      const result = await api('/api/tenant/v1/platform-admin/payments/' + encodeURIComponent(auditButton.dataset.audit) + '/audit');
      const lines = (result.audit || []).map(x => x.decision.toUpperCase() + ' · Rs. ' + Number(x.amount_pkr).toLocaleString() + ' · ' + x.actor_name + ' · ' + new Date(x.created_at).toLocaleString() + (x.reason ? ' · ' + x.reason : ''));
      alert(lines.join('\n') || 'No decision history yet.');
    } catch (error) { toast(error.message); }
  }
});
api('/api/tenant/me').then(loadDashboard).catch(() => { $('#login').classList.remove('hidden'); $('#workspace').classList.add('hidden'); });
