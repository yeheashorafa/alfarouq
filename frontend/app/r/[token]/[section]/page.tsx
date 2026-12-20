'use client';
import { Fragment, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { api } from '@/lib/api';
import type { Movement } from '@/lib/types';
import type { Period } from '@/lib/operations';
import { money,fmtDate,monthName } from '@/lib/format';
import CouncilNav, { officials } from '@/components/CouncilNav';
import PublicMovements from '@/components/PublicMovements';

type Row = {fills?: {previous:string;reading:string;usage:string;amount:string}[];name:string; previous:string|null; reading:string|null; usage:string|null; amount:string;
  previous_due:string; adjustment:string; paid:string; remaining:string;current_remaining:string};
type Data = {periods:Period[];period:Period|null;rows:Row[];families:{name:string;active:boolean;remaining:string}[];movements:Movement[]};
const cash = (n:string) => money(Number(n));
const total = (rows:Row[],k:'paid'|'remaining'|'amount') =>
  money(rows.reduce((sum,r)=>sum+Math.round(Number(r[k])*100),0)/100);

export default function CouncilPage(){
  const {token,section} = useParams<{token:string;section:string}>();
  return <Council key={token+'/'+section} token={token} section={section}/>;
}
function Council({token,section}:{token:string;section:string}){
  const person = officials.find(x=>x.key===section);
  const water = section.startsWith('water_');
  const [data,set] = useState<Data|null>(null);
  const [error,problem] = useState('');
  const [period,select] = useState(''),[query,find] = useState('');
  const [families,toggle] = useState(false);
  useEffect(()=>{
    let live=true,request=0;
    const refresh=async()=>{
      const id=++request;
      try{
        const result=await api<Data>('/api/public/'+encodeURIComponent(token)+'/council/'+encodeURIComponent(section)+(period?'?period='+period:''));
        if(live && request===id){set(result);problem('');}
      }catch(e){
        if(live && request===id){set(null);problem((e as Error).message);}
      }
    };
    void refresh();
    const timer=setInterval(refresh,60000);
    window.addEventListener('focus',refresh);
    return ()=>{live=false;clearInterval(timer);window.removeEventListener('focus',refresh);};
  },[token,section,period]);
  const p=data?.period;
  const rows=data?.rows || [];
  const shown=rows.filter(r=>r.name.includes(query.trim()));
  const directory=(data?.families||[]).filter(f=>f.name.includes(query.trim()));
  const unit = p?.unit==='kg'?'الكيلو':water?'الكوب':'الخدمات';
  return <>
    <CouncilNav token={token} section={section}/>
    <main className="container council-page">
      <div className="council-title"><small>مجلس عمارة الفاروق · للاطلاع فقط</small>
        <h1>{person?.title}</h1><p>{person?.section}</p></div>
      {error?<p role="alert" className="alert err">{error}</p>:!data?<div className="spinner"/>:
        section==='finance'?<PublicMovements rows={data.movements}/>:
        <>
          <section className="card council-tools">
            <div className="seg">
              <button className={!families?'on':''} aria-pressed={!families} onClick={()=>toggle(false)}>الكشف</button>
              <button className={families?'on':''} aria-pressed={families} onClick={()=>toggle(true)}>العائلات</button>
            </div>
            {!families && p && <label>{water?'الأسبوع':'الشهر'}
              <select className="input" value={p.id} onChange={e=>{select(e.target.value);set(null);find('');}}>
                {data.periods.map(t=><option key={t.id} value={t.id}>{water?fmtDate(t.starts)+' — '+fmtDate(t.ends):monthName(t.starts)+' '+t.starts.slice(0,4)}</option>)}
              </select>
            </label>}
            <label>بحث عن عائلة<input className="input" type="search" placeholder="اسم العائلة" value={query} onChange={e=>find(e.target.value)}/></label>
          </section>
          {families?<section className="card council-table">
            <h2>العائلات · {directory.length}</h2><p className="muted">الرصيد حتى آخر كشف</p>
            <div className="sheet-scroll" role="region" aria-label="قائمة العائلات" tabIndex={0}>
            <table><thead><tr><th>اسم العائلة</th><th>الاشتراك</th><th>المتبقي</th></tr></thead>
              <tbody>{directory.map((f,i)=><tr key={i}><td data-label="اسم العائلة">{f.name}</td>
                <td data-label="الاشتراك">{f.active?'نشط':'متوقف'}</td><td data-label="المتبقي">{cash(f.remaining)}</td></tr>)}</tbody>
            </table></div>{!directory.length && <p>لا توجد عائلات مطابقة.</p>}
          </section>:!p?<p className="card">لا توجد كشوف حتى الآن.</p>:<>
            <section className="card totals council-stats">
              <div>سعر {unit}<bdi>{cash(p.rate)}</bdi></div>
              <div>العائلات<bdi>{rows.length}</bdi></div>
              <div>مبلغ الكشف<bdi>{total(rows,'amount')}</bdi></div>
              <div>المحصّل<bdi>{total(rows,'paid')}</bdi></div>
              <div>المتبقي مع الديون<bdi>{total(rows,'remaining')}</bdi></div>
            </section>
            <section className="card council-table">
              <h2>كشف {water?'الأسبوع':'الشهر'}</h2>
              <p className="muted">المحصّل هو ما سجّله المسؤول للعائلات. يعرض الصندوق المبالغ التي سجّلها المالي عند الاستلام.</p>
              <div className="sheet-scroll" role="region" aria-label="تفاصيل الكشف" tabIndex={0}>
              <table><thead><tr>
                <th>اسم العائلة</th>{water&&<><th>السابقة</th><th>القراءة</th><th>الاستهلاك</th></>}
                <th>المبلغ</th><th>دين سابق</th><th>التعديل</th><th>المدفوع</th><th>المتبقي</th><th>الحالة</th>
              </tr></thead><tbody>{shown.map((r,i)=>{
                const missing=water && r.reading===null;
                const state=missing?'بانتظار القراءة':Number(r.paid)>0?(Number(r.current_remaining)>0?'دفع جزئي':'دفع'):Number(r.remaining)>0?'لم يدفع':'لا مستحق';
                return <Fragment key={i}>
                  {r.fills?.map((x,n) => <tr key={n} className="council-fill">
                    <td data-label="اسم العائلة">{r.name} · تعبئة {n+1}</td>
                    <td data-label="السابقة">{x.previous}</td><td data-label="القراءة">{x.reading}</td>
                    <td data-label="الاستهلاك">{x.usage}</td>
                    <td data-label="المبلغ"><bdi>{Number(x.amount).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:5})} ₪</bdi></td>
                    <td colSpan={5} className="fill-space" />
                  </tr>)}
                  <tr className={r.fills?'fill-total':undefined}><td data-label="اسم العائلة">{r.fills?'مجموع ':''}{r.name}</td>
                  {water&&<><td data-label="السابقة">{r.fills?'—':r.previous??'—'}</td><td data-label="القراءة">{r.fills?'—':r.reading??'—'}</td><td data-label="الاستهلاك">{r.usage??'—'}</td></>}
                  <td data-label="المبلغ">{missing?'—':cash(r.amount)}</td><td data-label="دين سابق">{cash(r.previous_due)}</td>
                  <td data-label="التعديل">{cash(r.adjustment)}</td><td data-label="المدفوع">{cash(r.paid)}</td>
                  <td data-label="المتبقي">{cash(r.remaining)}</td><td data-label="الحالة"><b className={state==='دفع'?'inc':state==='لم يدفع'?'exp':'muted'}>{state}</b></td>
                  </tr>
                </Fragment>;
              })}</tbody></table></div>{!shown.length && <p>لا توجد عائلات مطابقة.</p>}
            </section>
          </>}
        </>}
    </main>
  </>;
}
