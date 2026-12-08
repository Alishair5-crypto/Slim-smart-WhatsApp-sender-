'use strict';
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
let me=null,templates=[],queue=[],preparedId=null,toastTimer;
function tenantPath(url){
  if(url==='/api/login')return '/api/tenant/login';
  if(url==='/api/me')return '/api/tenant/me';
  if(url==='/api/logout')return '/api/tenant/logout';
  if(url==='/api/dashboard')return '/api/tenant/v1/dashboard';
  if(url==='/api/templates')return '/api/tenant/v1/templates';
  if(url.startsWith('/api/templates/'))return '/api/tenant/v1/templates/'+url.slice('/api/templates/'.length);
  if(url==='/api/send/prepare')return '/api/tenant/v1/messages/prepare';
  const confirm=url.match(/^\/api\/messages\/([^/]+)\/confirm$/);
  if(confirm)return '/api/tenant/v1/messages/'+encodeURIComponent(confirm[1])+'/confirm-opened';
  if(url==='/api/analytics')return '/api/tenant/v1/analytics';
  if(url==='/api/subscription')return '/api/tenant/v1/subscription';
  if(url==='/api/payments')return '/api/tenant/v1/payments';
  if(url==='/api/settings')return '/api/tenant/v1/settings';
  if(url==='/api/users')return '/api/tenant/v1/users';
  if(url.startsWith('/api/users/'))return '/api/tenant/v1/users/'+url.slice('/api/users/'.length);
  return url;
}
async function api(url,method='GET',body){
  const target=tenantPath(url);
  if(url==='/api/settings'&&method==='POST')method='PUT';
  const response=await fetch(target,{method,credentials:'same-origin',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  const data=await response.json().catch(()=>({}));
  if(!response.ok){if(response.status===401){showLogin();throw Error('Please sign in again. Your tenant session may have expired.')}if(response.status===402){showUpgrade();throw Error(data.error||'Subscription expired')}const error=new Error(data.error||'Request failed');error.status=response.status;throw error}
  return data;
}
function toast(t){const el=$('#toast');if(!el)return;el.textContent=t;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),3200)}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function showLogin(){$('#loginScreen').classList.remove('hidden');$('#app').classList.add('hidden')}
function showApp(){$('#loginScreen').classList.add('hidden');$('#app').classList.remove('hidden')}
function showUpgrade(){$('#modalTitle').textContent='Subscription required';$('#modalText').textContent='Your current plan has expired. Renew your plan to continue.';$('#modal').classList.remove('hidden')}
function setUser(u){$('#sideUser').innerHTML=esc(u.name)+'<small>'+esc(u.role)+'</small>';$('#topUser').textContent=(u.name||'U')[0].toUpperCase();$('#welcomeName').textContent=u.name||u.username;$('#planChip').textContent=(me?.plan?.plan||'FREE')+' PLAN'}
async function loadMe(){
  try{
    const x=await api('/api/me');
    const sub=await api('/api/subscription');
    me={...x.user,organization:x.organization,plan:sub.subscription||{plan:'FREE'}};
    setUser(x.user);showApp();route();
  }catch{showLogin()}
}
function route(){
  const p=location.pathname,valid=['/','/send','/templates','/analytics','/subscription','/settings'],r=valid.includes(p)?p:'/';
  $$('.view').forEach(v=>v.classList.toggle('hidden',v.id!=='view-'+(r==='/'?'dashboard':r.slice(1))));
  $$('[data-route]').forEach(a=>a.classList.toggle('active',a.dataset.route===r));
  $('#pageTitle').textContent=({'/':'Dashboard','/send':'Send Message','/templates':'Templates','/analytics':'Analytics','/subscription':'Subscription','/settings':'Settings'})[r];
  if(r==='/')loadDashboard();if(r==='/send')loadTemplates();if(r==='/templates')loadTemplateCards();if(r==='/analytics')loadAnalytics();if(r==='/subscription')loadSubscription();if(r==='/settings')loadSettings();
  $('.sidebar')?.classList.remove('open');
}
function navigate(path){history.pushState({},'',path);route();window.scrollTo(0,0)}
document.addEventListener('click',e=>{const a=e.target.closest('a[data-route],a[href="/send"],a[href="/templates"],a[href="/analytics"],a[href="/subscription"],a[href="/settings"]');if(a&&a.getAttribute('href')?.startsWith('/')){e.preventDefault();navigate(a.getAttribute('href'))}});
window.addEventListener('popstate',route);
$('#loginForm').addEventListener('submit',async e=>{e.preventDefault();$('#loginError').textContent='';const fd=new FormData(e.target);try{await api('/api/login','POST',{username:fd.get('username'),password:fd.get('password')});await loadMe();toast('Signed in to your workspace')}catch(err){$('#loginError').textContent=err.message}});
$('#logoutBtn').onclick=async()=>{try{await api('/api/logout','POST',{});}finally{me=null;showLogin();}};
$('#menuBtn').onclick=()=>$('.sidebar').classList.toggle('open');
$('#modalClose').onclick=()=>$('#modal').classList.add('hidden');
async function loadDashboard(){
  try{
    const [d,messages]=await Promise.all([api('/api/dashboard'),api('/api/tenant/v1/messages?limit=5')]);
    $('#storageWarning').classList.add('hidden');
    $('#totalSent').textContent=d.totalSent.toLocaleString();$('#todaySent').textContent=d.todaySent.toLocaleString();$('#templateCount').textContent=d.templatesCount.toLocaleString();
    $('#usersCount').textContent='Tenant scoped';$('#dailyLimit').textContent='of '+d.dailyLimit+' daily';
    $('#trialBanner').classList.toggle('hidden',!d.daysLeft&&d.activePlan!=='FREE');
    $('#trialText').textContent=d.daysLeft+' day(s) left — upgrade for higher limits.';
    $('#trialBanner strong').textContent=d.activePlan==='FREE'?'3 Days Free Trial':'Plan active';
    $('#planChip').textContent=d.activePlan+' PLAN';
    $('#recentMessages').innerHTML=messages.length?messages.map(m=>'<tr><td>'+esc(m.phone)+'</td><td>'+esc(m.body.slice(0,48))+'</td><td><span class="pill">'+esc(m.status)+'</span></td><td>'+new Date(m.created_at).toLocaleDateString()+'</td></tr>').join(''):'<tr><td colspan="4" class="empty">No messages yet. Start with Send Message.</td></tr>';
    if(d.daysLeft===0&&d.activePlan==='FREE')showUpgrade();
  }catch(e){toast(e.message)}
}
async function loadTemplates(){
  try{templates=await api('/api/templates');$('#templateSelect').innerHTML='<option value="">Custom message</option>'+templates.map(t=>'<option value="'+esc(t.id)+'">'+esc(t.name)+'</option>').join('')}
  catch(e){toast(e.message)}
}
$('#templateSelect').onchange=()=>{const t=templates.find(x=>x.id===$('#templateSelect').value);if(t)$('#messageText').value=t.body};
async function importContacts(rows){
  const added=[],errors=[];
  for(const row of rows){
    try{const result=await api('/api/tenant/v1/contacts','POST',{phone:row.phone,name:row.name||'',city:row.city||'',offer:row.offer||'',consent:true});added.push(result.contact)}
    catch(error){errors.push({phone:row.phone,error:error.message})}
  }
  return {contacts:added,added:added.length,skipped:errors.length,errors};
}
$('#sendForm').onsubmit=async e=>{
  e.preventDefault();
  try{
    if(!$('#campaignConsent').checked)throw Error('Confirm customer opt-in before preparing a marketing message.');
    const phone=$('#phone').value,t=templates.find(x=>x.id===$('#templateSelect').value),file=$('#mediaFile').files[0];
    await importContacts([{phone,consent:'yes'}]);
    const result=await api('/api/send/prepare','POST',{phone,body:$('#messageText').value,templateId:t?.id||null,optInConfirmed:true});
    preparedId=result.message.id;
    const tab=window.open(result.url,'_blank','noopener');if(!tab)location.href=result.url;
    toast('WhatsApp opened. Review the message and press Send there.');
    $('#confirmSend')?.remove();
    const button=document.createElement('button');button.id='confirmSend';button.className='btn outline wide';button.textContent='✓ I pressed Send in WhatsApp — Confirm';
    button.onclick=async()=>{await api('/api/messages/'+preparedId+'/confirm','POST',{});button.remove();preparedId=null;toast('Handoff confirmation recorded. Delivery is not verified.');loadDashboard()};
    $('#sendForm').appendChild(button);
    if(file)toast('Attach '+file.name+' manually inside WhatsApp.');
  }catch(error){toast(error.message)}
};
function parseCsv(text){const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).filter(x=>x.trim());if(!lines.length)return[];const parse=line=>{const a=[];let v='',q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'&&line[i+1]==='"'&&q){v+='"';i++}else if(c==='"')q=!q;else if(c===','&&!q){a.push(v.trim());v=''}else v+=c}a.push(v.trim());return a};const heads=parse(lines.shift()).map(x=>x.toLowerCase());return lines.map(line=>{const vals=parse(line),o={};heads.forEach((h,i)=>o[h]=vals[i]||'');return {phone:o.phone||o.number||o.mobile,name:o.name||'',city:o.city||'',offer:o.offer||''}})}
$('#importCsvBtn').onclick=async()=>{try{const f=$('#csvFile').files[0];if(!f)throw Error('Choose a CSV file');if(!$('#csvConsent').checked)throw Error('Confirm customer opt-in before importing');const result=await importContacts(parseCsv(await f.text()));queue=result.contacts;$('#csvStatus').textContent=result.added+' contacts imported · '+result.skipped+' rows skipped';renderQueue();toast('Contact import complete')}catch(e){toast(e.message)}};
function renderQueue(){$('#bulkQueue').classList.toggle('empty',!queue.length);$('#bulkQueue').innerHTML=queue.length?queue.map((c,i)=>'<div class="queue-item"><span><b>'+esc(c.name||'Customer')+'</b><br>'+esc(c.phone)+'</span><button class="btn outline" data-queue="'+i+'">Prepare next</button></div>').join(''):'No contacts loaded.'}
$('#bulkQueue').onclick=e=>{const b=e.target.closest('[data-queue]');if(!b)return;const c=queue[+b.dataset.queue];b.disabled=true;b.textContent='Loaded';$('#phone').value=c.phone;$('#campaignConsent').checked=true;$('#messageText').value=(templates.find(t=>t.id==='promo')?.body||'Assalam-o-Alaikum {{name}}! {{offer}}').replace('{{name}}',c.name||'').replace('{{city}}',c.city||'').replace('{{offer}}',c.offer||'');toast('Contact loaded. Review before opening WhatsApp.')};
async function loadTemplateCards(){
  try{templates=await api('/api/templates');$('#templateGrid').innerHTML=templates.map(t=>'<article class="template-card"><span class="pill">'+esc(t.category)+'</span><h3>'+esc(t.name)+'</h3><p>'+esc(t.body)+'</p><div class="actions"><button class="btn outline" data-edit="'+esc(t.id)+'">Edit</button><button class="btn subtle" data-delete="'+esc(t.id)+'">Delete</button></div></article>').join('')||'<p class="empty">No templates saved.</p>'}
  catch(e){toast(e.message)}
}
$('#newTemplateBtn').onclick=()=>{$('#templateForm').reset();$('#tplId').value='';$('#editorTitle').textContent='Create Template';$('#templateEditor').classList.remove('hidden');$('#templateEditor').scrollIntoView({behavior:'smooth'})};
$('#closeEditor').onclick=()=>$('#templateEditor').classList.add('hidden');
$('#templateGrid').onclick=async e=>{const edit=e.target.closest('[data-edit]'),del=e.target.closest('[data-delete]');if(edit){const t=templates.find(x=>x.id===edit.dataset.edit);$('#tplId').value=t.id;$('#tplName').value=t.name;$('#tplCategory').value=t.category;$('#tplBody').value=t.body;$('#editorTitle').textContent='Edit Template';$('#templateEditor').classList.remove('hidden')}if(del&&confirm('Delete this template?')){await api('/api/templates/'+del.dataset.delete,'DELETE');loadTemplateCards();toast('Template deleted')}};
$('#templateForm').onsubmit=async e=>{e.preventDefault();try{await api('/api/templates','POST',{id:$('#tplId').value||undefined,name:$('#tplName').value,category:$('#tplCategory').value,body:$('#tplBody').value});$('#templateEditor').classList.add('hidden');loadTemplateCards();toast('Template saved')}catch(error){toast(error.message)}};
async function loadAnalytics(){
  try{const d=await api('/api/analytics');$('#aTotal').textContent=d.totalSent;$('#aRate').textContent=d.handoffConfirmationRate==null?'—':d.handoffConfirmationRate+'%';$('#aTop').textContent=d.mostUsedTemplate;const max=Math.max(1,...d.series.map(x=>x.count));$('#chart').innerHTML=d.series.map(x=>'<div class="bar-item"><b>'+x.count+'</b><div class="bar-fill" style="height:'+Math.max(3,x.count/max*140)+'px"></div><span>'+x.date.slice(5)+'</span></div>').join('')}
  catch(e){toast(e.message)}
}
async function loadSubscription(){
  try{
    const [d,dash]=await Promise.all([api('/api/subscription'),api('/api/dashboard')]),p=d.subscription||{plan:'FREE',status:'missing'};
    me.plan=p;$('#currentPlan').textContent=p.plan==='FREE'?'FREE TRIAL':p.plan;$('#planUsage').textContent=dash.todaySent+' / '+(p.plan==='BUSINESS'?'Unlimited':p.plan==='PRO'?800:50)+' messages today';$('#daysLeft').textContent=p.plan==='FREE'?(dash.daysLeft?dash.daysLeft+' days left in trial':'Trial expired — upgrade to continue'):'Monthly plan status: '+p.status;
    $('#planGrid').innerHTML=d.plans.map(x=>'<article class="plan-card '+(x.id==='PRO'?'featured':'')+'"><h3>'+esc(x.name)+'</h3><div class="price">Rs. '+Number(x.price).toLocaleString()+'<small>'+(x.price?'/ month':'')+'</small></div><p class="muted">'+esc(x.limit)+' WhatsApp handoffs</p><ul>'+(x.id==='BUSINESS'?'<li>Up to 3 workspace users</li><li>Auto-reply configuration (API integration required)</li>':'<li>Tenant-isolated workspace</li>')+'</ul><button class="btn '+(x.id==='PRO'?'primary':'outline')+' wide" data-plan="'+x.id+'">'+(x.id===p.plan?'Current Plan':'Choose '+x.name)+'</button></article>').join('');
    $('#paymentHistory').innerHTML=d.payments.length?d.payments.map(x=>'<div class="user-row"><span>'+esc(x.plan)+' · Rs. '+Number(x.amount_pkr).toLocaleString()+'<small>'+esc(x.status)+'</small></span></div>').join(''):'No payment requests yet.';
    $('#adminPayments').classList.add('hidden');$('#adminActivate').classList.add('hidden');
    loadAdminPayments();
  }catch(e){toast(e.message)}
}
$('#planGrid').onclick=e=>{const b=e.target.closest('[data-plan]');if(b&&b.dataset.plan!=='FREE')$('#paymentPlan').value=b.dataset.plan};
$$('.copy-btn').forEach(b=>b.onclick=()=>navigator.clipboard.writeText(b.dataset.copy).then(()=>toast('Copied')).catch(()=>toast('Copy unavailable')));
$('#paymentForm').onsubmit=async e=>{e.preventDefault();try{const f=$('#paymentShot').files[0];if(!f)throw Error('Select payment screenshot');if(f.size>2*1024*1024)throw Error('Screenshot must be under 2 MB');const reader=new FileReader();reader.onload=async()=>{try{await api('/api/payments','POST',{plan:$('#paymentPlan').value,screenshot:reader.result});toast('Payment request submitted for platform review');loadSubscription()}catch(error){toast(error.message)}};reader.readAsDataURL(f)}catch(error){toast(error.message)}};
async function loadAdminPayments(){
  try{
    const result=await api('/api/tenant/v1/platform-admin/payments');$('#adminPayments').classList.remove('hidden');
    $('#pendingPayments').innerHTML=result.payments.map(x=>'<div class="user-row"><span>'+esc(x.plan)+' · Rs. '+Number(x.amount_pkr).toLocaleString()+(x.has_screenshot?'<br><a class="text-link" target="_blank" rel="noopener" href="/api/tenant/v1/platform-admin/payments/'+encodeURIComponent(x.payment_id)+'/screenshot">View proof</a>':'')+'</span><button class="btn outline" data-decision="approved" data-payment="'+esc(x.payment_id)+'">Approve</button><button class="btn subtle" data-decision="rejected" data-payment="'+esc(x.payment_id)+'">Reject</button></div>').join('')||'<p class="empty">No pending payments.</p>';
  }catch(error){if(error.status!==403)toast(error.message)}
}
$('#pendingPayments').onclick=async e=>{const b=e.target.closest('[data-decision]');if(!b)return;const decision=b.dataset.decision,reason=decision==='rejected'?prompt('Enter rejection reason (required):'):'';if(decision==='rejected'&&!reason?.trim())return;if(!confirm('Confirm '+decision+'?'))return;try{await api('/api/tenant/v1/platform-admin/payments/'+encodeURIComponent(b.dataset.payment)+'/decision','POST',{decision,reason});toast('Payment '+decision);loadAdminPayments()}catch(error){toast(error.message)}};
async function loadSettings(){
  try{
    const settings=await api('/api/settings');
    $('#businessName').value=settings.businessName||'';$('#businessPhone').value=settings.whatsappNumber||'';$('#defaultMessage').value=settings.defaultMessage||'';$('#autoReplyToggle').checked=!!settings.autoReplyEnabled;$('#autoReplyText').value=settings.autoReplyText||'';
  }catch(error){toast(error.message);return}
  try{
    const userData=await api('/api/users');
    $('#userList').innerHTML=userData.users.map(u=>'<div class="user-row"><span><b>'+esc(u.name)+'</b><small>'+esc(u.username)+' · '+esc(u.role)+'</small></span>'+(u.role==='user'?'<button class="copy-btn" data-remove="'+esc(u.id)+'">Remove</button>':'')).join('');
    $('#userLimitNote').textContent=userData.users.length+'/3 users active · Business plan limit.';$('#userForm').classList.toggle('hidden',userData.plan!=='BUSINESS'||!['owner','admin'].includes(me.role));
  }catch(error){$('#userForm').classList.add('hidden');$('#userList').textContent=error.status===403?'Only workspace owners and admins can manage users.':error.message}
  $('#refCode').textContent='Referral tracking not enabled';$('#refCount').textContent='0 tracked referrals';$('#copyReferral').disabled=true;
}
$('#settingsForm').onsubmit=async e=>{e.preventDefault();try{await api('/api/settings','PUT',{businessName:$('#businessName').value,whatsappNumber:$('#businessPhone').value,defaultMessage:$('#defaultMessage').value,autoReplyEnabled:$('#autoReplyToggle').checked,autoReplyText:$('#autoReplyText').value});toast('Settings saved')}catch(error){toast(error.message)}};
$('#userForm').onsubmit=async e=>{e.preventDefault();try{await api('/api/users','POST',{name:$('#newUserName').value,username:$('#newUsername').value,password:$('#newUserPassword').value});e.target.reset();loadSettings();toast('Workspace user added')}catch(error){toast(error.message)}};
$('#userList').onclick=async e=>{const b=e.target.closest('[data-remove]');if(b&&confirm('Remove this user from the workspace?')){try{await api('/api/users/'+b.dataset.remove,'DELETE');loadSettings();toast('Workspace membership removed')}catch(error){toast(error.message)}}};
const pass=$('#passwordForm');if(pass)pass.closest('.panel')?.classList.add('hidden');
$('#copyReferral').onclick=()=>toast('Referral tracking is not enabled yet');
loadMe();
