'use client';
import { useCallback, useEffect, useState, useRef } from 'react';
import { api } from '@/lib/api';
import { CATEGORIES, fmtDate, money, today } from '@/lib/format';
import { FinanceExports } from '@/components/ReportExports';
import { useAuth } from '@/components/auth';
import type { Payer, Tx } from '@/lib/types';

export default function Transactions() {
  const {user}=useAuth();
  const manager = user?.role === 'admin' || user?.role === 'finance';
  const [review, setReview] = useState(false);
  const [hasReview, setHasReview] = useState(false);
  const [more,setMore]=useState(false);
  const pending = useRef(false);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<Tx[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [payers, setPayers] = useState<Payer[]>([]);
  const [type, setType] = useState<'income' | 'expense'>('income');
  const [f, setF] = useState({ amount: '', date: today(), payer_id: '', category: CATEGORIES[0], note: '' });
  const [msg, setMsg] = useState<{ ok: boolean; m: string } | null>(null);
  const [cancel, setCancel] = useState<{ id: number; reason: string } | null>(null);

  const load = useCallback(async (reviewOnly = new URLSearchParams(window.location.search).get('review') === '1') => {
    const readList = (only: boolean) => api<{list: Tx[]; hasMore: boolean; hasReview: boolean}>(
      '/api/admin/transactions' + (only ? '?review=1' : '')
    );
    const [result, b] = await Promise.all([readList(reviewOnly), api<{ payers: Payer[] }>('/api/admin/payers')]);
    const finished = reviewOnly && !result.list.length;
    const a = finished ? await readList(false) : result;
    const showReview = reviewOnly && !finished;
    if (showReview !== (new URLSearchParams(window.location.search).get('review') === '1')) {
      window.history.replaceState(window.history.state, '', showReview ? '/admin/transactions?review=1' : '/admin/transactions');
    }
    setHasReview(a.hasReview ?? a.list.some(t => t.account_code === 'karim_review' && t.status === 'active'));
    setReview(showReview); setList(a.list); setMore(a.hasMore); setPayers(b.payers); setLoaded(true);
    setF((x) => (b.payers.some(p => String(p.id) === x.payer_id) ? x : { ...x, payer_id: '' }));
  }, []);
  useEffect(() => {
    void load().catch(e=>setMsg({ok:false,m:e.message}));
  }, [load]);

  const flash = (ok: boolean, m: string) => { setMsg({ ok, m }); setTimeout(() => setMsg(null), 3500); };

  const reset = () => { setEditing(null); setType('income'); setF({ amount: '', date: today(), payer_id: '', category: CATEGORIES[0], note: '' }); request.current = null; };
  const beginEdit = (t: Tx) => { if (pending.current) return; setCancel(null); setEditing(t.id); setType(t.type); setF({amount: String(t.amount), date:t.date, payer_id:String(t.payer_id), category:t.category === 'كهرباء الدرج' ? 'كهرباء' : t.category, note:t.note || ''}); formRef.current?.scrollIntoView({block:'start'}); formRef.current?.querySelector('input')?.focus({preventScroll:true}); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pending.current || !loaded || !f.payer_id) return;
    pending.current = true; setBusy(true);
    try {
      const body = { ...f, type, amount: Number(f.amount), payer_id: Number(f.payer_id) };
      if (editing !== null) {
        await api(`/api/admin/transactions/${editing}`, {method:'PATCH',body});
        reset(); flash(true,'تم تعديل الحركة وتحديث الرصيد');
        await load(); return;
      }
      const payload = JSON.stringify(body);
      if (!request.current || request.current.payload !== payload) request.current = { payload, id: crypto.randomUUID() };
      await api('/api/admin/transactions', { body: { ...body, request_id: request.current.id } });
      request.current = null;
      setF({ ...f, amount: '', note: '' }); flash(true, 'تم الحفظ، وتحدثت صفحة الأعضاء'); await load();
    } catch (x) { flash(false, (x as Error).message); } finally { pending.current = false; setBusy(false); }
  };
  const classify = async (tx:Tx, payer:Payer) => {
    if (pending.current || !confirm('تسجيل الحركة #' + tx.id + ' بمبلغ ' + money(tx.amount) + ' باسم ' + payer.name + '؟')) return;
    pending.current=true;setBusy(true);
    try {
      await api('/api/admin/transactions/'+tx.id+'/account',{method:'PATCH',body:{expected_payer:tx.payer_id,payer_id:payer.id}});
      await load();
      flash(true, review && !new URLSearchParams(window.location.search).has('review')
        ? 'تم تصنيف كل الحركات. بقي رصيد الصندوق كما هو.'
        : 'تم تحديث الحساب دون تغيير رصيد الصندوق');
    } catch (e) { flash(false,(e as Error).message); }
    finally { pending.current=false;setBusy(false); }
  };
  const doCancel = async () => {
    if (!cancel || pending.current) return;
    pending.current = true; setBusy(true);
    try { await api(`/api/admin/transactions/${cancel.id}/cancel`, { body: { reason: cancel.reason } }); setCancel(null); flash(true, 'أُلغيت الحركة وبقي أثرها في السجل'); await load(); }
    catch (x) { flash(false, (x as Error).message); } finally { pending.current = false; setBusy(false); }
  };

  return (
    <>
      <div className="head top"><h2>الحركات</h2>{(user?.role==='admin'||user?.role==='finance')&&<a className="btn ghost" href="/api/admin/transactions.xlsx" download>تصدير كل الحركات Excel</a>}</div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'err'}`}>{msg.m}</div>}
      {manager && <FinanceExports payers={payers} />}
      {!review && <form ref={formRef} className="card form" onSubmit={save}>
        <h3>{editing === null ? 'إضافة حركة جديدة' : 'تعديل الحركة'}</h3>
        <div className="seg">
          <button type="button" className={type === 'income' ? 'on inc' : ''} onClick={() => setType('income')}>+ مدخول</button>
          <button type="button" className={type === 'expense' ? 'on exp' : ''} onClick={() => setType('expense')}>− مصروف</button>
        </div>
        <div className="fgrid">
          <label>المبلغ (₪)<input className="input" type="number" inputMode="decimal" min="0.01" step="0.01" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></label>
          <label>التاريخ<input className="input" type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required /></label>
          <label htmlFor="transaction-payer">مسؤول الدفع<select id="transaction-payer" aria-label="مسؤول الدفع" className="input" value={f.payer_id} onChange={(e) => setF({ ...f, payer_id: e.target.value })} required disabled={!loaded || !payers.length}><option value="">اختر مسؤول الدفع</option>{payers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label htmlFor="transaction-category">البند<select id="transaction-category" aria-label="البند" className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{[...new Set([...CATEGORIES, f.category])].map((c) => <option key={c}>{c}</option>)}</select></label>
          <label className="wide">ملاحظة داخلية<input className="input" value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="مثال: صيانة لمبات الدرج" /></label>
        </div>
        {loaded && !payers.length && <p role="alert" className="alert err">لا يوجد مسؤولو دفع. أضف مسؤولًا من الإعدادات.</p>}
        {!loaded && <button type="button" className="btn ghost" onClick={() => load().catch(e => setMsg({ok:false,m:e.message}))}>إعادة تحميل البيانات</button>}
        <button className="btn gold" disabled={busy || !loaded || !f.payer_id}>{editing === null ? 'حفظ الحركة' : 'حفظ التعديل'}</button>
        {editing !== null && <button type="button" className="btn ghost" disabled={busy} onClick={reset}>تراجع عن التعديل</button>}
      </form>}

      <section className="card" style={{ marginTop: 14 }}>
        <div className="head">
          <h3>{review?'حركات أبو كريم بحاجة لمراجعة':'كل الحركات'}</h3>
          {manager && (hasReview || review) && <button className="btn ghost sm" disabled={busy || !loaded} onClick={async()=>{
            setBusy(true);
            try {
              await load(!review);
              reset();setCancel(null);
            } catch(e){ flash(false,(e as Error).message); }
            finally{ setBusy(false); }
          }}>{review?'عرض كل الحركات':'بحاجة لمراجعة'}</button>}
        </div>
        {review && <p className="muted">هذه الحركات محسوبة في الإجمالي. اختر خدمات أو مياه لتحديد الحساب.</p>}
        <table className="tbl">
          <thead><tr><th>التاريخ</th><th>النوع</th><th>البيان</th><th>المسؤول</th><th>المبلغ</th><th /></tr></thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.id} className={t.status === 'cancelled' ? 'x' : ''}>
                <td data-label="التاريخ">{fmtDate(t.date)}</td>
                <td data-label="النوع"><span className={`chip ${t.type === 'income' ? 'i' : 'e'}`}>{t.type === 'income' ? 'مدخول' : 'مصروف'}</span></td>
                <td data-label="البيان">{t.category}{t.note && <> · {t.note}</>}{t.created_by_name && <small className="muted"> · أدخلها {t.created_by_name}</small>}</td>
                <td data-label="المسؤول">{t.payer_name}</td>
                <td data-label="المبلغ"><b className={t.type === 'income' ? 'inc' : 'exp'}>{money(t.amount)}</b></td>
                <td data-label="">
                  {manager && t.account_code && t.status === 'active' && (
                    <div className="actions account-actions">
                      {payers.filter(p=>p.account_code && p.id!==t.payer_id).map(p=>
                        <button className="btn sm ghost" key={p.id} disabled={busy || editing!==null} onClick={()=>void classify(t,p)}>
                          {t.account_code==='karim_review'?p.duty:'نقل إلى '+p.duty}
                        </button>)}
                    </div>
                  )}
                  {t.status === 'cancelled' ? <small className="muted">ملغاة: {t.cancel_reason}</small>
                    : t.account_code==='karim_review' ? <small className="muted">بانتظار تصنيف المدير أو المالي</small>
                    : t.transfer_id ? <span className="tag">تسليم معتمد #{t.transfer_id}</span> : cancel?.id === t.id ? (
                      <span className="inl">
                        <input className="input" autoFocus placeholder="سبب الإلغاء" value={cancel.reason} onChange={(e) => setCancel({ id: t.id, reason: e.target.value })} />
                        <button className="btn sm danger" onClick={doCancel} disabled={busy}>تأكيد</button>
                        <button className="btn sm ghost" onClick={() => setCancel(null)}>تراجع</button>
                      </span>
                    ) : <span className="inl"><button className="btn sm ghost" disabled={busy} onClick={() => beginEdit(t)}>تعديل</button><button className="btn sm ghost" onClick={() => setCancel({ id: t.id, reason: '' })} disabled={busy || editing !== null} >إلغاء</button></span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {more&&<button className="btn ghost" disabled={busy} onClick={async()=>{
          const last=list.at(-1);if(!last||busy)return;
          setBusy(true);
          try{
            const page=await api<{list:Tx[];hasMore:boolean}>('/api/admin/transactions?'+(review?'review=1&':'')+'before_date='+last.date+'&before_id='+last.id);
            setList(old=>[...old,...page.list]);setMore(page.hasMore);
          }catch(e){flash(false,(e as Error).message)}finally{setBusy(false)}
        }}>عرض حركات أقدم</button>}
      </section>
    </>
  );
}
