'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, Plus, Minus, History } from 'lucide-react';
import { useAuth } from '@/components/auth';
import { api } from '@/lib/api';
import { today, fmtDate, money } from '@/lib/format';

type Deduction = {
  id: number; amount: string; reason: string; author: string;
  category: 'services' | 'water'; deducted_on: string;
};
type Debt = {
  id: number; name: string; amount: string; reason: string; paid_on: string;
  remaining: string; deductions: Deduction[]; author: string;
};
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
          {d.deductions.length > 0 && (
            <details>
              <summary><History size={16} aria-hidden /> سجل الخصومات ({d.deductions.length})</summary>
              <ul>
                {d.deductions.map(x => (
                  <li key={x.id}>
                    <div><strong>{x.category === 'water' ? 'مياه' : 'خدمات'}</strong>
                      {' · '}<bdi>{fmtDate(x.deducted_on)}</bdi>{x.reason && <div>{x.reason}</div>}</div>
                    <bdi>{amount(x.amount)}</bdi>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </article>
      ))}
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
  const after = debt ? cents(debt.remaining) - cents(value) : 0;
  useEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || after < 0) return;
    const fields = new FormData(event.currentTarget);
    const data = { ...Object.fromEntries(fields), amount: Number(value),
      ...(debt ? { expected_remaining: debt.remaining } : {}) };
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
              <select className="input" name="category" required defaultValue="">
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
            defaultValue={debt && debt.paid_on > today() ? debt.paid_on : today()} required />
        </label>
        <label>{debt ? 'تفاصيل الخصم (اختياري)' : 'سبب الدفع'}
          <input className="input" name="reason" maxLength={300} required={!debt}
            placeholder={debt ? 'مثال، خدمات شهر آذار' : 'مثال، صيانة مضخة المياه'} />
        </label>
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
