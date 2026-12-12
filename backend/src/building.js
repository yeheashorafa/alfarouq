const express=require('express');
const db=require('./db');
const {validDate,validId,validAmount}=require('./validation');
const DEPTS=['water_internal','water_external','services'];
const cents=v=>Math.round(Number(v||0)*100);
const decimal=v=> (v/100).toFixed(2);
const reading=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1e10&&Math.abs(v*1000-Math.round(v*1000))<1e-5;
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
module.exports=function({auth,safe,HttpError,log}){
 const router=express.Router();
 const fail=(status,msg)=>{throw new HttpError(status,msg)};
 const manager=u=>['admin','finance'].includes(u.role);
 const allowed=(u,d)=>DEPTS.includes(d)&&(manager(u)||u.role===d);
 const route=(method,url,fn)=>router[method](url,safe(fn));
 router.use(safe(auth));
 router.use((req,res,next)=>manager(req.user)||DEPTS.includes(req.user.role)?next():res.status(403).json({error:'غير مصرح'}));
 async function lock(q,d,u){
   if(!allowed(u,d)) fail(403,'غير مصرح لهذا القسم');
   const row=await q.get('SELECT * FROM building_departments WHERE code=? FOR UPDATE',[d]);
   if(!row)fail(404,'القسم غير موجود');
   return row;
 }
 async function period(q,id,u){
   if(!validId(id))fail(400,'معرف غير صحيح');
   const p=await q.get('SELECT * FROM building_periods WHERE id=?',[Number(id)]);
   if(!p)fail(404,'الفترة غير موجودة');
   await lock(q,p.department,u);
   return q.get('SELECT * FROM building_periods WHERE id=? FOR UPDATE',[Number(id)]);
 }
 const open=p=>{if(p.status!=='open')fail(409,'الفترة مغلقة')};
 async function rows(q,p){
   return q.all(`SELECT c.*, COALESCE((SELECT SUM(x.amount) FROM building_payments x WHERE x.charge_id=c.id),0) paid,
   COALESCE(s.opening_due,0)+COALESCE((SELECT SUM(h.amount-COALESCE((SELECT SUM(z.amount) FROM building_payments z WHERE z.charge_id=h.id),0)) FROM building_charges h JOIN building_periods hp ON hp.id=h.period_id WHERE h.family_id=c.family_id AND hp.department=p.department AND hp.starts<p.starts),0) previous_due
   FROM building_charges c JOIN building_periods p ON p.id=c.period_id JOIN building_subscriptions s ON s.family_id=c.family_id AND s.department=p.department WHERE c.period_id=? ORDER BY c.family_name,c.id`,[p.id]);
 }
 route('get','/departments',async(req,res)=>res.json({departments:DEPTS.filter(d=>allowed(req.user,d))}));
 route('get','/:department/families',async(req,res)=>{
  const d=req.params.department;if(!allowed(req.user,d))fail(403,'غير مصرح');
  res.json({families:await db.all('SELECT f.id,f.name,f.location,f.reference_code,s.active,s.initial_reading,s.opening_due FROM building_families f JOIN building_subscriptions s ON s.family_id=f.id WHERE s.department=? ORDER BY f.name',[d])});
 });
 route('post','/:department/families',async(req,res)=>{
  const d=req.params.department,b=req.body||{};
  const name=typeof b.name==='string'?b.name.trim():'',ref=typeof b.reference_code==='string'?b.reference_code.trim():'';
  if(!name||name.length>120||ref.length>60||!reading(b.initial_reading??0)||!((b.opening_due??0)===0||validAmount(b.opening_due)))fail(400,'بيانات العائلة غير صحيحة');
  const result=await db.transaction(async q=>{
   await lock(q,d,req.user);
   const location=d==='water_external'?'external':'internal';
   await q.run('INSERT INTO building_families(name,location,reference_code) VALUES(?,?,?) ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)',[name,location,ref]);
   const family=await q.get('SELECT id FROM building_families WHERE location=? AND name=? AND reference_code=?',[location,name,ref]);
   if(await q.get('SELECT family_id FROM building_subscriptions WHERE family_id=? AND department=?',[family.id,d]))fail(409,'الاشتراك موجود');
   await q.run('INSERT INTO building_subscriptions(family_id,department,initial_reading,opening_due) VALUES(?,?,?,?)',[family.id,d,b.initial_reading??0,b.opening_due??0]);
   const p=await q.get("SELECT * FROM building_periods WHERE department=? AND status='open'",[d]);
   if(p)await q.run('INSERT INTO building_charges(period_id,family_id,family_name,previous_reading,amount) VALUES(?,?,?,?,?)',[p.id,family.id,name,d==='services'?null:(b.initial_reading??0),d==='services'?p.rate:0]);
   await log(req.user.id,'building_family','إضافة اشتراك في '+d,q);
   return family.id;
  });res.status(201).json({id:result});
 });
 route('patch','/:department/families/:id',async(req,res)=>{
  const d=req.params.department;if(!validId(req.params.id)||typeof req.body?.active!=='boolean')fail(400,'بيانات غير صحيحة');
  await db.transaction(async q=>{await lock(q,d,req.user);const result=await q.run('UPDATE building_subscriptions SET active=? WHERE family_id=? AND department=?',[Number(req.body.active),Number(req.params.id),d]);if(!result.affectedRows)fail(404,'الاشتراك غير موجود');await log(req.user.id,'building_family','تعديل حالة اشتراك في '+d,q)});
  res.json({ok:true});
 });
 route('get','/:department/periods',async(req,res)=>{
  const d=req.params.department;if(!allowed(req.user,d))fail(403,'غير مصرح');
  res.json({periods:await db.all('SELECT * FROM building_periods WHERE department=? ORDER BY starts DESC',[d])});
 });
 route('post','/:department/periods',async(req,res)=>{
  const d=req.params.department,b=req.body||{},rate=b.rate??(d==='services'?50:null);
  if(!validDate(b.starts)||!validDate(b.ends)||b.ends<b.starts||!validAmount(rate))fail(400,'بيانات الفترة غير صحيحة');
  const days=(Date.parse(b.ends)-Date.parse(b.starts))/86400000;
  if(d==='services'){const next=new Date(b.starts+'T00:00:00Z');next.setUTCMonth(next.getUTCMonth()+1);next.setUTCDate(0);if(!b.starts.endsWith('-01')||b.ends!==next.toISOString().slice(0,10))fail(400,'حدد شهرًا كاملًا')}
  else if(days!==7)fail(400,'حدد أسبوعًا من سبعة أيام');
  const id=await db.transaction(async q=>{
   await lock(q,d,req.user);
   const last=await q.get('SELECT * FROM building_periods WHERE department=? ORDER BY starts DESC LIMIT 1',[d]);
   if(last&&(last.status!=='closed'||b.starts<last.ends||(d==='services'&&b.starts===last.ends)))fail(409,'أغلق الفترة السابقة وحدد فترة لاحقة');
   const p=await q.run('INSERT INTO building_periods(department,starts,ends,rate) VALUES(?,?,?,?)',[d,b.starts,b.ends,rate]);
   const families=await q.all('SELECT f.id,f.name,s.initial_reading FROM building_families f JOIN building_subscriptions s ON s.family_id=f.id WHERE s.department=? AND s.active=1 AND f.active=1',[d]);
   for(const f of families){
    const prev=await q.get('SELECT c.current_reading FROM building_charges c JOIN building_periods p ON p.id=c.period_id WHERE c.family_id=? AND p.department=? ORDER BY p.starts DESC LIMIT 1',[f.id,d]);
    await q.run('INSERT INTO building_charges(period_id,family_id,family_name,previous_reading,amount) VALUES(?,?,?,?,?)',[p.insertId,f.id,f.name,d==='services'?null:(prev?.current_reading??f.initial_reading),d==='services'?rate:0]);
   }
   await log(req.user.id,'building_period','إنشاء فترة '+d,q);return p.insertId;
  });res.status(201).json({id});
 });
 route('get','/period/:id',async(req,res)=>{
  if(!validId(req.params.id))fail(400,'معرف غير صحيح');
  const p=await db.get('SELECT * FROM building_periods WHERE id=?',[Number(req.params.id)]);
  if(!p)fail(404,'الفترة غير موجودة');if(!allowed(req.user,p.department))fail(403,'غير مصرح');
  res.json({period:p,rows:await rows(db,p)});
 });
 route('patch','/period/:id/charge/:charge',async(req,res)=>{
  const b=req.body||{};if(!validId(req.params.charge)||typeof b.note!=='string'||b.note.length>300)fail(400,'بيانات غير صحيحة');
  await db.transaction(async q=>{
   const p=await period(q,req.params.id,req.user);open(p);
   const c=await q.get('SELECT * FROM building_charges WHERE id=? AND period_id=? FOR UPDATE',[Number(req.params.charge),p.id]);if(!c)fail(404,'السجل غير موجود');
   let amount=c.amount,current=c.current_reading;
   if(p.department!=='services'){
    if(!reading(b.current_reading)||b.current_reading<Number(c.previous_reading))fail(400,'القراءة الحالية غير صحيحة');
    current=b.current_reading;amount=decimal(Math.round((Math.round(current*1000)-Math.round(Number(c.previous_reading)*1000))*cents(p.rate)/1000));
   }
   const paid=await q.get('SELECT COALESCE(SUM(amount),0) n FROM building_payments WHERE charge_id=?',[c.id]);
   const row=(await rows(q,p)).find(r=>r.id===c.id);
   if(cents(amount)+cents(row.previous_due)<cents(paid.n))fail(409,'المبلغ أقل من الدفعات المسجلة');
   await q.run('UPDATE building_charges SET current_reading=?,amount=?,note=? WHERE id=?',[current,amount,b.note.trim(),c.id]);
   await log(req.user.id,'building_reading','تحديث سجل #'+c.id,q);
  });res.json({ok:true});
 });
 route('post','/period/:id/charge/:charge/payment',async(req,res)=>{
  const b=req.body||{};if(!validId(req.params.charge)||!validAmount(b.amount)||!uuid(b.request_id))fail(400,'دفعة غير صحيحة');
  await db.transaction(async q=>{
   const p=await period(q,req.params.id,req.user);open(p);
   const c=await q.get('SELECT * FROM building_charges WHERE id=? AND period_id=? FOR UPDATE',[Number(req.params.charge),p.id]);if(!c)fail(404,'السجل غير موجود');
   const prior=await q.get('SELECT * FROM building_payments WHERE request_id=?',[b.request_id]);
   if(prior){if(prior.charge_id!==c.id||cents(prior.amount)!==cents(b.amount))fail(409,'معرف مكرر');return}
   const paid=await q.get('SELECT COALESCE(SUM(amount),0) n FROM building_payments WHERE charge_id=?',[c.id]);
   const row=(await rows(q,p)).find(r=>r.id===c.id);
   if(p.department!=='services'&&c.current_reading===null)fail(409,'احفظ القراءة أولاً');
   if(cents(paid.n)+cents(b.amount)>cents(c.amount)+cents(row.previous_due))fail(400,'الدفعة أكبر من إجمالي المستحق');
   await q.run('INSERT INTO building_payments(charge_id,amount,request_id,created_by) VALUES(?,?,?,?)',[c.id,b.amount,b.request_id,req.user.id]);
   await log(req.user.id,'building_payment','تسجيل دفعة للقسم '+p.department,q);
  });res.json({ok:true});
 });
 route('post','/period/:id/status',async(req,res)=>{
  const status=req.body?.status;if(!['open','closed'].includes(status))fail(400,'حالة غير صحيحة');
  await db.transaction(async q=>{
   const p=await period(q,req.params.id,req.user);
   if(status==='open'){
    if(req.user.role!=='admin')fail(403,'إعادة الفتح للمدير فقط');
    if(await q.get('SELECT id FROM building_periods WHERE department=? AND starts>? LIMIT 1',[p.department,p.starts]))fail(409,'لا يمكن إعادة فتح فترة لها فترة لاحقة');
   }else if(p.department!=='services'&&await q.get('SELECT id FROM building_charges WHERE period_id=? AND current_reading IS NULL LIMIT 1',[p.id]))fail(409,'أكمل جميع القراءات');
   await q.run('UPDATE building_periods SET status=? WHERE id=?',[status,p.id]);await log(req.user.id,'building_period','تغيير حالة الفترة #'+p.id,q);
  });res.json({ok:true});
 });
 async function funds(q,d){
  const a=await q.get('SELECT COALESCE(SUM(x.amount),0) n FROM building_payments x JOIN building_charges c ON c.id=x.charge_id JOIN building_periods p ON p.id=c.period_id WHERE p.department=?',[d]);
  const b=await q.get("SELECT COALESCE(SUM(amount),0) n FROM building_transfers WHERE department=? AND status IN ('pending','accepted')",[d]);
  return cents(a.n)-cents(b.n);
 }
 route('get','/:department/transfers',async(req,res)=>{
  const d=req.params.department;if(!allowed(req.user,d))fail(403,'غير مصرح');
  res.json(await db.transaction(async q=>({available:Number(decimal(await funds(q,d))),transfers:await q.all('SELECT * FROM building_transfers WHERE department=? ORDER BY id DESC',[d])})));
 });
 route('post','/:department/transfers',async(req,res)=>{
  const d=req.params.department,b=req.body||{};if(!validAmount(b.amount)||!uuid(b.request_id))fail(400,'مبلغ غير صحيح');
  await db.transaction(async q=>{await lock(q,d,req.user);const old=await q.get('SELECT * FROM building_transfers WHERE request_id=?',[b.request_id]);if(old){if(old.department!==d||cents(old.amount)!==cents(b.amount))fail(409,'معرف مكرر');return}if(cents(b.amount)>await funds(q,d))fail(400,'المبلغ يتجاوز المتاح');await q.run('INSERT INTO building_transfers(department,amount,request_id,created_by) VALUES(?,?,?,?)',[d,b.amount,b.request_id,req.user.id]);await log(req.user.id,'building_transfer','طلب تسليم '+d,q)});
  res.status(201).json({ok:true});
 });
 route('post','/transfer/:id/decision',async(req,res)=>{
  if(!manager(req.user)||!validId(req.params.id))fail(403,'غير مصرح');
  const status=req.body?.status,date=req.body?.date;if(!['accepted','rejected'].includes(status)||!validDate(date))fail(400,'بيانات غير صحيحة');
  await db.transaction(async q=>{
   const t=await q.get('SELECT * FROM building_transfers WHERE id=?',[Number(req.params.id)]);if(!t)fail(404,'الطلب غير موجود');
   const d=await lock(q,t.department,req.user);const current=await q.get('SELECT * FROM building_transfers WHERE id=? FOR UPDATE',[t.id]);if(current.status===status)return;if(current.status!=='pending')fail(409,'الطلب مغلق');
   let tx=null;if(status==='accepted'){if(!d.payer_id)fail(409,'مسؤول الدفع غير مربوط');const result=await q.run("INSERT INTO transactions(type,amount,date,payer_id,category,note,created_by) VALUES('income',?,?,?,?,?,?)",[t.amount,date,d.payer_id,t.department==='services'?'خدمات':'تعبئة مياه','تسليم قسم '+t.department+' #'+t.id,req.user.id]);tx=result.insertId;}
   await q.run('UPDATE building_transfers SET status=?,transaction_id=?,accepted_by=? WHERE id=?',[status,tx,req.user.id,t.id]);await log(req.user.id,'building_transfer','قرار تسليم #'+t.id+' '+status,q);
  });res.json({ok:true});
 });
 return router;
};
