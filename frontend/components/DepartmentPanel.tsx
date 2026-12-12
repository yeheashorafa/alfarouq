'use client';
import {useCallback,useEffect,useRef,useState} from 'react';
import {api} from '@/lib/api';
import {today,money} from '@/lib/format';
import {departmentLabels} from '@/lib/building';
import {useAuth} from '@/components/auth';
import type {Department} from '@/lib/types';
type Period={id:number;starts:string;ends:string;rate:string;status:'open'|'closed'};
type Family={id:number;name:string;reference_code:string;active:number;initial_reading:string;opening_due:string};
type Charge={id:number;family_name:string;previous_reading:string|null;current_reading:string|null;amount:string;paid:string;previous_due:string;note:string};
type Transfer={id:number;amount:string;status:string;transaction_id:number|null};
const base='/api/building';
export default function DepartmentPanel({department:d}:{department:Department}){
 const {user}=useAuth(),services=d==='services',manager=user?.role==='admin'||user?.role==='finance';
 const [families,setFamilies]=useState<Family[]>([]),[periods,setPeriods]=useState<Period[]>([]),[id,setId]=useState<number|null>(null);
 const [detail,setDetail]=useState<{period:Period;rows:Charge[]}|null>(null),[funds,setFunds]=useState<{available:number;transfers:Transfer[]}>({available:0,transfers:[]});
 const [family,setFamily]=useState({name:'',reference_code:'',initial_reading:'0',opening_due:'0'});
 const [start,setStart]=useState(services?today().slice(0,7)+'-01':today()),[rate,setRate]=useState(services?'50':''),[transfer,setTransfer]=useState('');
 const [msg,setMsg]=useState(''),[busy,setBusy]=useState(false),[search,setSearch]=useState('');
 const pending=useRef(false),keys=useRef(new Map<string,string>());
 const requestId=(key:string)=>{let v=keys.current.get(key);if(!v){v=crypto.randomUUID();keys.current.set(key,v)}return v};
 const load=useCallback(async()=>{const [f,p,t]=await Promise.all([api<{families:Family[]}>(base+'/'+d+'/families'),api<{periods:Period[]}>(base+'/'+d+'/periods'),api<typeof funds>(base+'/'+d+'/transfers')]);setFamilies(f.families);setPeriods(p.periods);setFunds(t);setId(old=>old??p.periods[0]?.id??null)},[d]);
 useEffect(()=>{load().catch(e=>setMsg(e.message))},[load]);
 const refresh=useCallback(async()=>{if(id!==null)setDetail(await api<{period:Period;rows:Charge[]}>(base+'/period/'+id))},[id]);
 useEffect(()=>{let active=true;setDetail(null);if(id!==null)api<{period:Period;rows:Charge[]}>(base+'/period/'+id).then(v=>{if(active)setDetail(v)}).catch(e=>{if(active)setMsg(e.message)});return()=>{active=false}},[id]);
 async function run(fn:()=>Promise<unknown>){if(pending.current)return;pending.current=true;setBusy(true);setMsg('');try{await fn();await load();await refresh();setMsg('تم الحفظ بنجاح')}catch(e){setMsg((e as Error).message)}finally{pending.current=false;setBusy(false)}}
 const end=()=>{const dt=new Date(start+'T00:00:00Z');if(services){dt.setUTCMonth(dt.getUTCMonth()+1);dt.setUTCDate(0)}else dt.setUTCDate(dt.getUTCDate()+7);return dt.toISOString().slice(0,10)};
 const open=detail?.period.status==='open';
 const total=(key:'amount'|'paid'|'previous_due')=>(detail?.rows.reduce((sum,r)=>sum+Math.round(Number(r[key])*100),0)??0)/100;
 return <><div className="head top"><h2>{departmentLabels[d]}</h2></div>
 {msg&&<p role="status" className="card">{msg}</p>}
 <section className="card"><h3>العائلات والاشتراكات</h3><form onSubmit={e=>{e.preventDefault();void run(async()=>{await api(base+'/'+d+'/families',{body:{...family,initial_reading:Number(family.initial_reading),opening_due:Number(family.opening_due)}});setFamily({name:'',reference_code:'',initial_reading:'0',opening_due:'0'})})}}><div className="fgrid">
 <label>اسم العائلة<input className="input" required maxLength={120} value={family.name} onChange={e=>setFamily({...family,name:e.target.value})}/></label>
 <label>رقم الشقة أو المرجع<input className="input" maxLength={60} value={family.reference_code} onChange={e=>setFamily({...family,reference_code:e.target.value})}/></label>
 {!services&&<label>القراءة الأولية<input className="input" type="number" min="0" step=".001" required value={family.initial_reading} onChange={e=>setFamily({...family,initial_reading:e.target.value})}/></label>}
 <label>الرصيد السابق<input className="input" type="number" min="0" step=".01" required value={family.opening_due} onChange={e=>setFamily({...family,opening_due:e.target.value})}/></label></div><button className="btn gold" disabled={busy}>إضافة اشتراك</button></form>
 <details><summary>عرض الاشتراكات ({families.length})</summary><ul className="plist">{families.map(f=><li key={f.id}><span>{f.name} {f.reference_code}</span><button className="btn sm ghost" disabled={busy} onClick={()=>void run(()=>api(base+'/'+d+'/families/'+f.id,{method:'PATCH',body:{active:!f.active}}))}>{f.active?'إيقاف الاشتراك':'تفعيل الاشتراك'}</button></li>)}</ul></details></section>
 <section className="card" style={{marginTop:14}}><h3>إنشاء {services?'شهر':'أسبوع'} جديد</h3><form onSubmit={e=>{e.preventDefault();void run(async()=>{const p=await api<{id:number}>(base+'/'+d+'/periods',{body:{starts:start,ends:end(),rate:Number(rate)}});setId(p.id)})}}><div className="fgrid"><label>بداية الفترة<input className="input" type={services?'month':'date'} value={services?start.slice(0,7):start} required onChange={e=>setStart(services?e.target.value+'-01':e.target.value)}/></label><label>{services?'الاشتراك الشهري':'سعر وحدة المياه'} (₪)<input className="input" type="number" min=".01" step=".01" required value={rate} onChange={e=>setRate(e.target.value)}/></label></div><button className="btn gold" disabled={busy||periods.some(p=>p.status==='open')}>إنشاء الفترة</button></form></section>
 <section className="card" style={{marginTop:14}}><h3>الكشف والأرشيف</h3><label>الفترة<select className="input" aria-label="الفترة" disabled={busy} value={id??''} onChange={e=>setId(Number(e.target.value)||null)}><option value="">اختر الفترة</option>{periods.map(p=><option key={p.id} value={p.id}>{p.starts} — {p.ends} ({p.status==='open'?'مفتوحة':'مغلقة'})</option>)}</select></label>
 {detail&&detail.period.id===id&&<><p>السعر: {money(Number(detail.period.rate))} | {open?'مفتوحة':'مغلقة'}</p><div className="kpis">{[['المستحق الحالي',total('amount')],['المدفوع',total('paid')],['السابق',total('previous_due')],['المتبقي',total('amount')+total('previous_due')-total('paid')]].map(([l,v])=><div className="card" key={l}><small>{l}</small><h3>{money(Number(v))}</h3></div>)}</div>
 <label>بحث عن عائلة<input className="input" value={search} onChange={e=>setSearch(e.target.value)}/></label>
 <div className="building-grid">{detail.rows.filter(r=>r.family_name.includes(search)).map(r=><ChargeCard key={r.id+':'+r.current_reading+':'+r.note+':'+r.paid} row={r} services={services} open={!!open} busy={busy} save={(current,note)=>run(()=>api(base+'/period/'+id+'/charge/'+r.id,{method:'PATCH',body:{current_reading:current,note}}))} pay={amount=>run(async()=>{const k='payment:'+r.id+':'+amount;await api(base+'/period/'+id+'/charge/'+r.id+'/payment',{body:{amount,request_id:requestId(k)}});keys.current.delete(k)})}/>)}</div>
 {(open||user?.role==='admin')&&<button className="btn ghost" disabled={busy} onClick={()=>{if(confirm(open?'إغلاق الفترة؟':'إعادة فتح الفترة؟'))void run(()=>api(base+'/period/'+id+'/status',{body:{status:open?'closed':'open'}}))}}>{open?'حفظ وإغلاق الفترة':'إعادة فتح الفترة'}</button>}</>}
 </section>
 <section className="card" style={{marginTop:14}}><h3>تسليم الأموال</h3><p>المتاح للتسليم: {money(funds.available)}</p><form onSubmit={e=>{e.preventDefault();void run(async()=>{const k='transfer:'+transfer;await api(base+'/'+d+'/transfers',{body:{amount:Number(transfer),request_id:requestId(k)}});keys.current.delete(k);setTransfer('')})}}><label>مبلغ التسليم<input className="input" type="number" min=".01" max={funds.available} step=".01" required value={transfer} onChange={e=>setTransfer(e.target.value)}/></label><button className="btn gold" disabled={busy||funds.available<=0}>إرسال طلب تسليم</button></form>
 <ul className="plist">{funds.transfers.map(t=><li key={t.id}><span>#{t.id} — {money(Number(t.amount))} — {t.status==='accepted'?'مستلم':t.status==='pending'?'بانتظار الاستلام':'مرفوض'}</span>{manager&&t.status==='pending'&&<span className="inl">{['accepted','rejected'].map(status=><button key={status} className="btn sm ghost" disabled={busy} onClick={()=>{if(confirm('تأكيد القرار؟'))void run(()=>api(base+'/transfer/'+t.id+'/decision',{body:{status,date:today()}}))}}>{status==='accepted'?'تأكيد الاستلام':'رفض'}</button>)}</span>}</li>)}</ul></section></>
}
function ChargeCard({row:r,services,open,busy,save,pay}:{row:Charge;services:boolean;open:boolean;busy:boolean;save:(n:number|null,note:string)=>Promise<void>;pay:(n:number)=>Promise<void>}){
 const [current,setCurrent]=useState(r.current_reading??''),[note,setNote]=useState(r.note),[payment,setPayment]=useState('');
 const remaining=Math.round((Number(r.amount)-Number(r.paid))*100)/100;
 return <article className="card"><h3>{r.family_name}</h3>{!services&&<p>السابقة: {r.previous_reading} | الحالية: {r.current_reading??'—'}</p>}<p>السابق: {money(Number(r.previous_due))} | الحالي: {money(Number(r.amount))} | المدفوع: {money(Number(r.paid))}</p><p>متبقي الحالي: {money(remaining)} — {remaining===0?'مسدد':Number(r.paid)>0?'جزئي':'غير مسدد'}</p>{open&&<><form onSubmit={e=>{e.preventDefault();void save(services?null:Number(current),note)}}>{!services&&<label>القراءة الحالية<input className="input" type="number" min={Number(r.previous_reading)} step=".001" required value={current} onChange={e=>setCurrent(e.target.value)}/></label>}<label>ملاحظات<input className="input" maxLength={300} value={note} onChange={e=>setNote(e.target.value)}/></label><button className="btn sm gold" disabled={busy}>حفظ السجل</button></form><form onSubmit={e=>{e.preventDefault();void pay(Number(payment))}}><label>دفعة<input className="input" type="number" min=".01" max={remaining} step=".01" required value={payment} onChange={e=>setPayment(e.target.value)}/></label><button className="btn sm ghost" disabled={busy||remaining<=0}>تسجيل دفعة</button> <button type="button" className="btn sm ghost" disabled={busy||remaining<=0} onClick={()=>void pay(remaining)}>دفع كامل الحالي</button></form></>}{!open&&<p>{r.note}</p>}</article>
}
