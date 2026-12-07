'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const PDFDocument = require('pdfkit');

const app = express();
app.set('trust proxy', 1);
app.use(express.json({limit:'2mb'}));
app.use(express.urlencoded({extended:true}));
app.use(express.static(path.join(__dirname,'public')));
const upload = multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024}});
const isVercel = !!process.env.VERCEL;
const DATA_FILE = isVercel ? '/tmp/slim-smart-data.json' : path.join(__dirname,'data.json');
const SESSION_SECRET = process.env.SESSION_SECRET || 'CHANGE_THIS_SESSION_SECRET_BEFORE_PRODUCTION';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '1234';
const TRIAL_DAYS = 3;
const day = () => new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Karachi'});
const iso = () => new Date().toISOString();
const id = (p) => p+'_'+crypto.randomBytes(7).toString('hex');
const defaultTemplates = [
 ['promo','Promo','Promo','Assalam-o-Alaikum {{name}}! Aaj ki special deal: {{offer}}. Mazeed maloomat ke liye reply karein.'],
 ['reminder','Reminder','Reminder','Salam {{name}}, aap ke liye ek friendly reminder. {{offer}}'],
 ['offer','Special Offer','Offer','{{name}}, sirf aap ke liye {{offer}}! Aaj hi rabta karein.'],
 ['eid','Eid Mubarak','Greeting','Eid Mubarak {{name}}! Aap aur aap ki family ke liye khushiyon bhari Eid.'],
 ['wedding','Wedding','Greeting','Mubarak ho {{name}}! Aap ki khushi mein hum bhi shareek hain.'],
 ['discount','Discount','Offer','{{name}}, {{offer}} ka faida uthayein. Limited-time discount!'],
 ['new-arrival','New Arrival','Promo','New arrival aa gaya hai {{name}}! Details: {{offer}}'],
 ['thank-you','Thank You','Greeting','Shukriya {{name}}! Aap ke trust aur support ka bohat shukriya.'],
 ['follow-up','Follow-up','Reminder','Salam {{name}}, kya aap ko mazeed details chahiye? Hum madad ke liye hazir hain.'],
 ['sale','Sale','Promo','Sale alert {{name}}! {{offer}}. Details ke liye reply karein.']
].map(x=>({id:x[0],name:x[1],category:x[2],message:x[3],createdAt:iso()}));
function initialData(){
 const started=iso();
 return {
  version:1,createdAt:started,
  settings:{businessName:'Slim Smart',whatsappNumber:'',defaultMessage:'Assalam-o-Alaikum {{name}}!',autoReplyEnabled:false,autoReplyMessage:'Shukriya, hum 5 minute mein reply karenge',referralCode:'SLIMSMART',referralCount:0},
  users:[{id:'owner',name:'Admin',username:'admin',passwordHash:hashPassword(ADMIN_PASSWORD),role:'admin',active:true,createdAt:started}],
  templates:defaultTemplates,contacts:[],messages:[],payments:[],
  subscription:{plan:'FREE',status:'trial',startedAt:started,trialEndsAt:new Date(Date.now()+TRIAL_DAYS*86400000).toISOString(),paidUntil:null},
  referrals:{code:'SLIMSMART',count:0}
 };
}
function hashPassword(p){return crypto.createHash('sha256').update(String(p)).digest('hex');}
function readData(){
 try { return JSON.parse(fs.readFileSync(DATA_FILE,'utf8')); }
 catch(e){ const d=initialData(); writeData(d); return d; }
}
function writeData(d){
 const tmp=DATA_FILE+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(d,null,2),{mode:0o600});
 fs.renameSync(tmp,DATA_FILE);
}
let db=readData();
function save(){writeData(db);}
function safeUser(u){return {id:u.id,name:u.name,username:u.username,role:u.role,active:u.active};}
function sign(value){return crypto.createHmac('sha256',SESSION_SECRET).update(value).digest('hex');}
function sessionCookie(user){
 const payload=Buffer.from(JSON.stringify({id:user.id,iat:Date.now()})).toString('base64url');
 return payload+'.'+sign(payload);
}
function getSession(req){
 const raw=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('ss_session='));
 if(!raw)return null;
 const token=decodeURIComponent(raw.slice('ss_session='.length));
 const parts=token.split('.');
 if(parts.length!==2 || sign(parts[0])!==parts[1])return null;
 try{
  const p=JSON.parse(Buffer.from(parts[0],'base64url').toString());
  if(Date.now()-p.iat>7*86400000)return null;
  const u=db.users.find(x=>x.id===p.id&&x.active);
  return u||null;
 }catch{return null;}
}
function auth(req,res,next){req.user=getSession(req);if(!req.user)return res.status(401).json({error:'Login required'});next();}
function admin(req,res,next){if(req.user.role!=='admin')return res.status(403).json({error:'Admin permission required'});next();}
function trialDaysLeft(){
 const s=db.subscription;
 if(s.plan!=='FREE')return null;
 return Math.max(0,Math.ceil((new Date(s.trialEndsAt).getTime()-Date.now())/86400000));
}
function trialExpired(){return db.subscription.plan==='FREE' && trialDaysLeft()===0;}
function messagesToday(){return db.messages.filter(m=>m.day===day()&&m.kind==='wa_opened').length;}
function planLimit(){return db.subscription.plan==='PRO'?800:db.subscription.plan==='BUSINESS'?Infinity:50;}
function assertPlan(){
 if(trialExpired())throw Object.assign(new Error('Trial expired. Upgrade to continue.'),{status:402});
 if(messagesToday()>=planLimit())throw Object.assign(new Error('Daily message limit reached.'),{status:429});
}
function normalizePhone(raw){
 let n=String(raw||'').replace(/\D/g,'');
 if(n.startsWith('0'))n='92'+n.slice(1);
 if(n.startsWith('3')&&n.length===10)n='92'+n;
 return n;
}
function validPhone(n){return /^923\d{9}$/.test(n);}
function waUrl(phone,message){
 return 'https://wa.me/'+phone+'?text='+encodeURIComponent(message);
}
function templateMessage(body,vars){
 return String(body||'').replace(/\{\{\s*(name|city|offer)\s*\}\}/gi,(_,k)=>String(vars[k.toLowerCase()]||''));
}
function getBusinessUsers(){return db.users.filter(u=>u.active);}
function requireBusiness(req,res,next){
 if(db.subscription.plan!=='BUSINESS')return res.status(403).json({error:'Business plan required'});
 next();
}
app.get('/api/health',(_req,res)=>res.json({ok:true,storage:isVercel?'temporary-json':'local-json',persistentStorage:isVercel?false:true,version:1}));
app.post('/api/login',(req,res)=>{
 const username=String(req.body.username||'admin').trim().toLowerCase();
 const password=String(req.body.password||'');
 const u=db.users.find(x=>x.username.toLowerCase()===username&&x.active&&x.passwordHash===hashPassword(password));
 if(!u)return res.status(401).json({error:'Username or password is incorrect'});
 res.setHeader('Set-Cookie','ss_session='+encodeURIComponent(sessionCookie(u))+'; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800'+(isVercel?'; Secure':''));
 res.json({ok:true,user:safeUser(u)});
});
app.post('/api/logout',(_req,res)=>{
 res.setHeader('Set-Cookie','ss_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'+(isVercel?'; Secure':''));
 res.json({ok:true});
});
app.get('/api/me',auth,(req,res)=>res.json({user:safeUser(req.user),subscription:db.subscription,daysLeft:trialDaysLeft(),trialExpired:trialExpired(),persistentStorage:!isVercel}));
app.get('/api/state',auth,(req,res)=>{
 const today=messagesToday();
 const opened=db.messages.filter(m=>m.kind==='wa_opened').length;
 const tplCounts={};db.messages.forEach(m=>{if(m.templateName)tplCounts[m.templateName]=(tplCounts[m.templateName]||0)+1;});
 const mostUsed=Object.entries(tplCounts).sort((a,b)=>b[1]-a[1])[0];
 res.json({
  stats:{totalSent:opened,todaySent:today,templatesCount:db.templates.length,activePlan:db.subscription.plan,usersActive:getBusinessUsers().length,usersLimit:db.subscription.plan==='BUSINESS'?3:1,messagesUsed:today,dailyLimit:planLimit()===Infinity?'Unlimited':planLimit(),mostUsedTemplate:mostUsed?mostUsed[0]:'—',successRate:null},
  subscription:db.subscription,daysLeft:trialDaysLeft(),trialExpired:trialExpired(),settings:db.settings,
  referral:db.referrals,storage:{persistent:!isVercel,message:isVercel?'Vercel JSON data is temporary and may reset. Connect persistent storage before real customer use.':'Local JSON file storage active.'},
  recent:db.messages.slice(-8).reverse()
 });
});
app.get('/api/templates',auth,(_req,res)=>res.json(db.templates));
app.post('/api/templates',auth,(req,res)=>{
 const {name,message,category}=req.body;
 if(!String(name||'').trim()||!String(message||'').trim())return res.status(400).json({error:'Template name and message are required'});
 const item={id:req.body.id||id('tpl'),name:String(name).trim(),message:String(message),category:['Promo','Reminder','Offer','Greeting'].includes(category)?category:'Promo',updatedAt:iso()};
 const i=db.templates.findIndex(t=>t.id===item.id);if(i>=0)db.templates[i]=item;else db.templates.push(item);
 save();res.json({ok:true,template:item});
});
app.delete('/api/templates/:id',auth,(req,res)=>{db.templates=db.templates.filter(t=>t.id!==req.params.id);save();res.json({ok:true});});
app.post('/api/send-link',auth,(req,res)=>{
 try{
  assertPlan();
  const phone=normalizePhone(req.body.phone);
  if(!validPhone(phone))return res.status(400).json({error:'Valid Pakistani mobile number required (03XXXXXXXXX)'});
  const contact=db.contacts.find(c=>c.phone===phone);
  if(!req.body.consentConfirmed && contact?.consent!=='yes')return res.status(403).json({error:'Customer consent is required before promotional messaging.'});
  if(contact?.consent==='no'||contact?.consent==='blocked')return res.status(403).json({error:'This customer opted out and is blocked.'});
  const tpl=db.templates.find(t=>t.id===req.body.templateId);
  const message=templateMessage(tpl?tpl.message:(req.body.message||db.settings.defaultMessage),req.body.variables||{});
  if(!message.trim())return res.status(400).json({error:'Message is required'});
  const url=waUrl(phone,message);
  db.messages.push({id:id('msg'),phone,message,templateId:tpl?.id||null,templateName:tpl?.name||null,kind:'wa_opened',status:'opened',day:day(),at:iso(),openedBy:req.user.id});
  if(!contact){db.contacts.push({phone,name:String(req.body.variables?.name||''),consent:'yes',consentSource:'user-confirmed',createdAt:iso()});}
  save();res.json({ok:true,url,phone,status:'opened_in_whatsapp',note:'WhatsApp opens with the message filled in. The user must press Send.'});
 }catch(e){res.status(e.status||500).json({error:e.message});}
});
app.post('/api/bulk/prepare',auth,(req,res)=>{
 try{
  assertPlan();
  const rows=Array.isArray(req.body.rows)?req.body.rows:[];
  if(!rows.length)return res.status(400).json({error:'CSV contains no contacts'});
  if(rows.length>500)return res.status(400).json({error:'Maximum 500 CSV rows per import'});
  const accepted=[],rejected=[];
  for(const row of rows){
   const phone=normalizePhone(row.phone||row.number);
   const contact=db.contacts.find(c=>c.phone===phone);
   const opted=String(row.consent||'').toLowerCase();
   const consented=contact?.consent==='yes'||['yes','true','1','opt-in','opted-in'].includes(opted);
   if(!validPhone(phone)){rejected.push({phone:row.phone,reason:'Invalid Pakistani number'});continue;}
   if(!consented||contact?.consent==='no'||contact?.consent==='blocked'){rejected.push({phone,reason:'Valid opt-in consent required'});continue;}
   accepted.push({phone,name:row.name||'',city:row.city||'',offer:row.offer||''});
  }
  res.json({ok:true,accepted,rejected,acceptedCount:accepted.length,rejectedCount:rejected.length,note:'Bulk mode opens one WhatsApp chat at a time. Each message requires a manual Send action.'});
 }catch(e){res.status(e.status||500).json({error:e.message});}
});
app.get('/api/analytics',auth,(_req,res)=>{
 const list=db.messages.filter(m=>m.kind==='wa_opened');
 const days=[];for(let i=6;i>=0;i--){const d=new Date(Date.now()-i*86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Karachi'});days.push({date:d,count:list.filter(m=>m.day===d).length});}
 const byTpl={};list.forEach(m=>{if(m.templateName)byTpl[m.templateName]=(byTpl[m.templateName]||0)+1;});
 res.json({totalOpened:list.length,todayOpened:messagesToday(),successRate:null,delivered:null,read:null,series:days,mostUsedTemplate:Object.entries(byTpl).sort((a,b)=>b[1]-a[1])[0]?.[0]||'—',daily:days,recent:list.slice(-50).reverse(),analyticsNote:'wa.me does not return delivery/read receipts. Counts represent WhatsApp chats opened from this app, not confirmed deliveries.'});
});
app.get('/api/settings',auth,(_req,res)=>res.json(db.settings));
app.post('/api/settings',auth,(req,res)=>{
 const allowed=['businessName','whatsappNumber','defaultMessage','autoReplyEnabled','autoReplyMessage'];
 const next={...db.settings};allowed.forEach(k=>{if(req.body[k]!==undefined)next[k]=req.body[k];});
 if(next.autoReplyEnabled&&!process.env.EVOLUTION_API_URL)return res.status(400).json({error:'Auto-reply needs a connected WhatsApp Business API/webhook. wa.me alone cannot receive replies.'});
 db.settings=next;save();res.json({ok:true,settings:db.settings});
});
app.get('/api/subscription',auth,(req,res)=>res.json({subscription:db.subscription,daysLeft:trialDaysLeft(),trialExpired:trialExpired(),messagesUsed:messagesToday(),dailyLimit:planLimit(),payments:db.payments.map(p=>({...p,screenshot:undefined}))}));
app.post('/api/payments',auth,upload.single('screenshot'),(req,res)=>{
 if(!['PRO','BUSINESS'].includes(req.body.plan))return res.status(400).json({error:'Select Pro or Business plan'});
 if(!req.file)return res.status(400).json({error:'Payment screenshot is required'});
 const payment={id:id('pay'),plan:req.body.plan,method:req.body.method||'Easypaisa',amount:req.body.plan==='PRO'?7000:10000,status:'pending',fileName:req.file.originalname,mimeType:req.file.mimetype,fileData:req.file.buffer.toString('base64'),createdAt:iso(),userId:req.user.id};
 db.payments.push(payment);save();res.json({ok:true,payment:{...payment,fileData:undefined},message:'Payment submitted. Admin approval is required.'});
});
app.get('/api/payments',auth,admin,(_req,res)=>res.json(db.payments.map(p=>({...p,fileData:undefined}))));
app.get('/api/payments/:id/screenshot',auth,admin,(req,res)=>{
 const p=db.payments.find(x=>x.id===req.params.id);if(!p)return res.status(404).json({error:'Payment not found'});
 res.type(p.mimeType).send(Buffer.from(p.fileData,'base64'));
});
app.post('/api/payments/:id/approve',auth,admin,(req,res)=>{
 const p=db.payments.find(x=>x.id===req.params.id);if(!p)return res.status(404).json({error:'Payment not found'});
 p.status='approved';p.approvedAt=iso();db.subscription={plan:p.plan,status:'active',startedAt:iso(),paidUntil:new Date(Date.now()+30*86400000).toISOString(),trialEndsAt:null};save();res.json({ok:true,subscription:db.subscription});
});
app.post('/api/subscription/test-activate',auth,admin,(req,res)=>{
 const plan=String(req.body.plan||'').toUpperCase();if(!['PRO','BUSINESS'].includes(plan))return res.status(400).json({error:'Choose PRO or BUSINESS'});
 db.subscription={plan,status:'active',startedAt:iso(),paidUntil:new Date(Date.now()+30*86400000).toISOString(),trialEndsAt:null};save();res.json({ok:true,subscription:db.subscription});
});
app.get('/api/users',auth,requireBusiness,admin,(_req,res)=>res.json(db.users.map(safeUser)));
app.post('/api/users',auth,requireBusiness,admin,(req,res)=>{
 if(getBusinessUsers().length>=3)return res.status(409).json({error:'Business plan allows a maximum of 3 active users, including Admin.'});
 const name=String(req.body.name||'').trim(),username=String(req.body.username||'').trim().toLowerCase(),password=String(req.body.password||'');
 if(!name||!username||password.length<4)return res.status(400).json({error:'Name, username and password (minimum 4 characters) are required'});
 if(db.users.some(u=>u.username.toLowerCase()===username))return res.status(409).json({error:'Username already exists'});
 const user={id:id('usr'),name,username,passwordHash:hashPassword(password),role:'staff',active:true,createdAt:iso()};db.users.push(user);save();res.json({ok:true,user:safeUser(user),count:getBusinessUsers().length,limit:3});
});
app.delete('/api/users/:id',auth,requireBusiness,admin,(req,res)=>{
 if(req.params.id==='owner')return res.status(400).json({error:'Owner account cannot be removed'});
 const u=db.users.find(x=>x.id===req.params.id);if(u){u.active=false;save();}res.json({ok:true,count:getBusinessUsers().length,limit:3});
});
app.get('/api/referral',auth,(_req,res)=>res.json(db.referrals));
app.post('/api/referral/use',auth,(req,res)=>{db.referrals.count++;db.referrals.code=db.referrals.code||'SLIMSMART';save();res.json({ok:true,referral:db.referrals});});
app.get('/api/invoice/:paymentId',auth,(req,res)=>{
 const p=db.payments.find(x=>x.id===req.params.paymentId&& (req.user.role==='admin'||x.userId===req.user.id));
 if(!p||p.status!=='approved')return res.status(404).json({error:'Approved payment invoice not found'});
 res.setHeader('Content-Type','application/pdf');res.setHeader('Content-Disposition','attachment; filename=slim-smart-invoice-'+p.id+'.pdf');
 const doc=new PDFDocument({margin:50});doc.pipe(res);doc.fontSize(22).text('Slim Smart', {align:'center'});doc.moveDown();doc.fontSize(16).text('Payment Invoice');doc.moveDown();doc.fontSize(12).text('Invoice: '+p.id);doc.text('Date: '+new Date(p.approvedAt).toLocaleString('en-PK'));doc.text('Plan: '+p.plan);doc.text('Amount: Rs. '+p.amount.toLocaleString('en-PK'));doc.text('Status: PAID');doc.moveDown();doc.text('Thank you for choosing Slim Smart.');doc.end();
});
app.get('/api/admin/summary',auth,admin,(_req,res)=>res.json({users:db.users.map(safeUser),payments:db.payments.map(p=>({...p,fileData:undefined})),storage:{persistent:!isVercel}}));
app.get(['/','/send','/templates','/analytics','/subscription','/settings'],(_req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
app.use((err,_req,res,_next)=>{console.error(err);res.status(500).json({error:'Unexpected server error'});});
const port=process.env.PORT||3000;
if(require.main===module)app.listen(port,()=>console.log('Slim Smart listening on '+port));
module.exports=app;
