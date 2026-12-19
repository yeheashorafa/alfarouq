'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, Plus, Minus, History, Trash2, Undo2 } from 'lucide-react';
import { useAuth } from '@/components/auth';
import { api, ApiError } from '@/lib/api';
import { today, fmtDate, money } from '@/lib/format';

type Deduction = {
  id: number; amount: string; reason: string; author: string;
  category: 'services' | 'water'; deducted_on: string;
};
type Debt = {
  id: number; name: string; amount: string; reason: string; paid_on: string;
  version: string; remaining: string; deductions: Deduction[]; author: string;
};
type Removal = {debt: Debt; deduction?: Deduction};
const endpoint = '/api/admin/debts';
const amount = (value: string) => money(Number(value));
const cents = (value: string) => Math.round(Number(value) * 100);

export default function DebtsPage() {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <p>مديونات العمارة متاحة للمدير فقط.</p>;
  return <Ledger />;
}

function Ledger() {
  const [rows, setRows] = useState<Debt[] | null>(null);
  const [query, search] = useState('');
  const [filter, select] = useState('all');
  const [dialog, open] = useState<'new' | Debt | null>(null);
  const [removal, askRemoval] = useState<Removal | null>(null);
  const [message, notify] = useState('');
  const [error, fail] = useState('');
  const version = useRef(0);
  const load = useCallback(async () => {
    const id = ++version.current;
    fail('');
    try {
      const result = await api<{ debts: Debt[] }>(endpoint);
      if (id === version.current) setRows(result.debts);
    } catch (e) {
      if (id === version.current) {
        fail((e as Error).message);
        setRows(null);
      }
    }
  }, []);
  useEffect(() => { void load(); return () => { version.current++; }; }, [load]);
  async function finishRemoval(stale?: string) {
    if (!removal) return;
    const {debt, deduction} = removal;
    notify('');
    if (deduction && filter === 'settled') select('all');
    await load();
    askRemoval(null);
    if (stale) fail(stale);
    else notify(deduction
      ? 'تم حذف الخصم وإرجاع ' + amount(deduction.amount) + ' إلى رصيد ' + debt.name
      : 'تم حذف مديونية ' + debt.name + ' وجميع خصوماتها');
  }
  const visible = rows?.filter(d => (d.name.includes(query.trim()) || d.reason.includes(query.trim())) &&
    (filter === 'all' || (filter === 'open') === (cents(d.remaining) > 0)));
  return (
    <div className="debt-page">
      <div className="head top">
        <h2><BookOpen size={24} aria-hidden /> مديونات العمارة</h2>
        <button className="btn gold" disabled={!rows} onClick={() => open('new')}>
          <Plus size={17} aria-hidden /> إضافة مديونية
        </button>
      </div>
      <p className="muted">سجّل ما دفعه الشخص عن العمارة، ثم اخصم منه المياه أو الخدمات يدويًا. يبقى الصندوق وكشوف العائلات كما هي.</p>
      {message && <div className="alert ok" role="status">{message}</div>}
      {error && <div className="alert err" role="alert">{error} <button className="btn ghost sm" onClick={load}>تحديث</button></div>}
      {!rows && !error && <p role="status">جارٍ التحميل…</p>}
      {!!rows?.length && (
        <div className="debt-search">
          <input className="input" type="search" aria-label="بحث بالاسم أو السبب" placeholder="بحث بالاسم أو السبب"
            value={query} onChange={e => search(e.target.value)} />
          <select className="input" aria-label="حالة الرصيد" value={filter} onChange={e => select(e.target.value)}>
            <option value="all">كل المديونيات</option>
            <option value="open">لها رصيد</option>
            <option value="settled">مسدّدة</option>
          </select>
        </div>
      )}
      {visible && !visible.length && <div className="card muted">{rows?.length ?
        'لا توجد مديونية مطابقة.' : 'لا توجد مديونيات بعد. اضغط «إضافة مديونية» لتسجيل أول مبلغ.'}</div>}
      {visible?.map(d => (
        <article key={d.id} className="card debt-record">
          <div className="debt-head">
            <div>
              <h3>{d.name}</h3>
              <span className="muted"><bdi>{fmtDate(d.paid_on)}</bdi> · {d.reason}</span>
            </div>
            {cents(d.remaining) > 0 ?
              <button className="btn gold sm" onClick={() => open(d)}>
                <Minus size={16} aria-hidden /> تسجيل خصم
              </button> : <strong className="inc">مسدّدة</strong>}
          </div>
          <dl className="debt-amounts">
            <div><dt>المبلغ الأصلي</dt><dd><bdi>{amount(d.amount)}</bdi></dd></div>
            <div><dt>الخصومات</dt><dd><bdi>{money((cents(d.amount) - cents(d.remaining)) / 100)}</bdi></dd></div>
            <div><dt>المتبقي له</dt><dd className="inc"><bdi>{amount(d.remaining)}</bdi></dd></div>
          </dl>
          <div className="debt-footer">
            {d.deductions.length > 0 && (
              <details>
                <summary><History size={16} aria-hidden /> سجل الخصومات ({d.deductions.length})</summary>
                <ul>
                  {d.deductions.map(x => (
                    <li key={x.id}>
                      <div><strong>{x.category === 'water' ? 'مياه' : 'خدمات'}</strong>
                        {' · '}<bdi>{fmtDate(x.deducted_on)}</bdi>{x.reason && <div>{x.reason}</div>}</div>
                      <div className="debt-line-actions">
                        <bdi>{amount(x.amount)}</bdi>
                        <button className="btn sm debt-remove" onClick={() => askRemoval({debt:d, deduction:x})}>
                          <Undo2 size={16} aria-hidden /> حذف الخصم
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <button className="btn sm debt-remove" onClick={() => askRemoval({debt:d})}>
              <Trash2 size={16} aria-hidden /> حذف المديونية
            </button>
          </div>
        </article>
      ))}
      {removal && <RemovalDialog {...removal} close={() => askRemoval(null)} done={finishRemoval} />}
      {dialog && <DebtDialog debt={dialog === 'new' ? null : dialog} close={() => open(null)}
        saved={() => {
          const added = dialog === 'new';
          if (added) { search(''); select('all'); }
          notify(added ? 'تم تسجيل المديونية' : 'تم تسجيل الخصم');
          open(null);
          setRows(null);
          void load();
        }} />}
    </div>
  );
}

function DebtDialog({ debt, saved, close }: { debt: Debt | null; saved: () => void; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const keys = useRef(new Map<string,string>());
  const [value, change] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const [category, setCategory] = useState('');
  const [date, setDate] = useState(() => debt && debt.paid_on > today() ? debt.paid_on : today());
  const similar = debt?.deductions.find(x =>
    x.deducted_on === date && x.category === category && cents(x.amount) === cents(value));
  const after = debt ? cents(debt.remaining) - cents(value) : 0;
  useEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || after < 0) return;
    if (similar && !window.confirm('سُجّل خصم بنفس المبلغ والبند والتاريخ. هل تريد تسجيل خصم إضافي؟')) return;
    const fields = new FormData(event.currentTarget);
    const data = { ...Object.fromEntries(fields), amount: Number(value),
      ...(debt ? { expected_remaining: debt.remaining, confirm_similar_id: similar?.id } : {}) };
    const key = JSON.stringify(data);
    if (!keys.current.has(key)) keys.current.set(key,crypto.randomUUID());
    pending.current = true;
    setBusy(true);
    fail('');
    try {
      await api(debt ? endpoint + '/' + debt.id + '/deductions' : endpoint, {
        body: { ...data, request_id: keys.current.get(key) },
      });
      saved();
    } catch (e) {
      fail((e as Error).message);
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <dialog ref={ref} className="pay-dialog debt-dialog" aria-labelledby="debt-dialog-title"
      onCancel={e => { e.preventDefault(); if (!pending.current) close(); }}>
      <form onSubmit={submit}>
        <h3 id="debt-dialog-title">{debt ? 'تسجيل خصم من رصيد ' + debt.name : 'إضافة مديونية'}</h3>
        {debt ? (
          <>
            <div>{debt.reason} · المتبقي <bdi>{amount(debt.remaining)}</bdi></div>
            <label>نوع الخصم
              <select className="input" name="category" required value={category} onChange={e => setCategory(e.target.value)}>
                <option value="" disabled>اختر نوع الخصم</option>
                <option value="services">خدمات</option><option value="water">مياه</option>
              </select>
            </label>
          </>
        ) : <label>اسم الشخص<input className="input" name="name" maxLength={120} required /></label>}
        <label>{debt ? 'مبلغ الخصم (₪)' : 'المبلغ المدفوع (₪)'}
          <input className="input" type="number" inputMode="decimal" min=".01" step=".01"
            max={debt?.remaining ?? 10000000} required value={value} onChange={e => change(e.target.value)} />
        </label>
        <label>{debt ? 'تاريخ الخصم' : 'تاريخ الدفع'}
          <input className="input" type="date" name="date" min={debt?.paid_on}
            value={date} onChange={e => setDate(e.target.value)} required />
        </label>
        <label>{debt ? 'تفاصيل الخصم (اختياري)' : 'سبب الدفع'}
          <input className="input" name="reason" maxLength={300} required={!debt}
            placeholder={debt ? 'مثال، خدمات شهر آذار' : 'مثال، صيانة مضخة المياه'} />
        </label>
        {similar && <div role="alert" className="alert err">
          يوجد خصم مماثل بتاريخ <bdi>{fmtDate(date)}</bdi> بقيمة <bdi>{amount(similar.amount)}</bdi>
          {similar.reason && ' مقابل ' + similar.reason}. تأكد أن هذا خصم إضافي قبل المتابعة.
        </div>}
        {debt && value && (after < 0 ? <strong className="exp">المبلغ أكبر من الرصيد المتبقي.</strong>
          : <strong>المتبقي بعد الخصم <bdi>{money(after / 100)}</bdi></strong>)}
        {error && <div className="alert err" role="alert">{error}</div>}
        <div className="actions">
          <button type="submit" disabled={busy || after < 0} className="btn gold">{debt ? 'تأكيد الخصم' : 'حفظ المديونية'}</button>
          <button type="button" disabled={busy} className="btn ghost" onClick={close}>إلغاء</button>
        </div>
      </form>
    </dialog>
  );
}

function RemovalDialog({debt, deduction, close, done}: Removal & {
  close: () => void;
  done: (stale?: string) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  useEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  async function remove() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    fail('');
    try {
      const path = endpoint + '/' + debt.id + (deduction ? '/deductions/' + deduction.id : '');
      await api(path, {method:'DELETE', body:{confirm:true, version:debt.version}});
      await done();
    } catch (e) {
      if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        await done(e.message);
        return;
      }
      fail((e as Error).message);
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <dialog ref={ref} className="pay-dialog debt-confirm" aria-labelledby="remove-debt-title"
      aria-describedby="remove-debt-info" onCancel={e => { e.preventDefault(); if (!pending.current) close(); }}>
      <h3 id="remove-debt-title">{deduction ? 'حذف الخصم؟' : 'حذف المديونية كاملة؟'}</h3>
      <div id="remove-debt-info">
        <strong>{debt.name}</strong>
        {deduction ? (
          <>
            <p>{deduction.category === 'water' ? 'مياه' : 'خدمات'} · <bdi>{fmtDate(deduction.deducted_on)}</bdi>
              {deduction.reason && ' · ' + deduction.reason}</p>
            <p>سيُعاد <bdi>{amount(deduction.amount)}</bdi> إلى الرصيد.</p>
            <div className="st">المتبقي الآن <bdi>{amount(debt.remaining)}</bdi></div>
            <div className="st inc">المتبقي بعد الحذف
              <bdi>{money((cents(debt.remaining) + cents(deduction.amount)) / 100)}</bdi>
            </div>
          </>
        ) : (
          <>
            <p><bdi>{fmtDate(debt.paid_on)}</bdi> · {debt.reason}</p>
            <div className="st">المبلغ الأصلي <bdi>{amount(debt.amount)}</bdi></div>
            <div className="st">المتبقي له <bdi>{amount(debt.remaining)}</bdi></div>
            <p className="exp">{debt.deductions.length
              ? 'سيُحذف هذا السجل وكل خصوماته (' + debt.deductions.length + ') نهائيًا.'
              : 'سيُحذف هذا السجل نهائيًا.'}</p>
          </>
        )}
      </div>
      {error && <div className="alert err" role="alert">{error}</div>}
      <div className="actions">
        <button className="btn ghost" disabled={busy} onClick={close}>إلغاء</button>
        <button className="btn danger" disabled={busy} onClick={remove}>
          {busy ? 'جارٍ الحذف…' : deduction ? 'تأكيد حذف الخصم' : 'تأكيد حذف المديونية'}
        </button>
      </div>
    </dialog>
  );
}
