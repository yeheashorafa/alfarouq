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
type Increase = {
  id: number; amount: string; reason: string; author: string; date: string;
};
type Debt = {
  id: number; name: string; amount: string; original_amount: string; reason: string; paid_on: string;
  version: string; remaining: string; deductions: Deduction[]; increases: Increase[]; author: string;
};
type DialogMode = { kind: 'new' } | { kind: 'deduct'; debt: Debt } | { kind: 'increase'; debt: Debt };
type Removal = { debt: Debt; deduction?: Deduction; increase?: Increase };
const endpoint = '/api/admin/debts';
const maxTotal = 10000000;
const amount = (value: string) => money(Number(value));
const cents = (value: string) => Math.round(Number(value) * 100);
const sumCents = (items: { amount: string }[]) => items.reduce((sum, x) => sum + cents(x.amount), 0);

export default function DebtsPage() {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <p>مديونات العمارة متاحة للمدير فقط.</p>;
  return <Ledger />;
}

function Ledger() {
  const [rows, setRows] = useState<Debt[] | null>(null);
  const [query, search] = useState('');
  const [filter, select] = useState('all');
  const [dialog, open] = useState<DialogMode | null>(null);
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
    const { debt, deduction, increase } = removal;
    notify('');
    if (deduction && filter === 'settled') select('all');
    if (increase && filter === 'open' && cents(debt.remaining) - cents(increase.amount) === 0) select('all');
    await load();
    askRemoval(null);
    if (stale) fail(stale);
    else notify(deduction
      ? 'تم حذف الخصم وإرجاع ' + amount(deduction.amount) + ' إلى رصيد ' + debt.name
      : increase
        ? 'تم حذف الزيادة وإنقاص ' + amount(increase.amount) + ' من رصيد ' + debt.name
        : 'تم حذف مديونية ' + debt.name + ' وجميع خصوماتها');
  }
  const term = query.trim();
  const visible = rows?.filter(d =>
    (d.name.includes(term) || d.reason.includes(term) || d.increases.some(x => x.reason.includes(term))) &&
    (filter === 'all' || (filter === 'open') === (cents(d.remaining) > 0)));
  return (
    <div className="debt-page">
      <div className="head top">
        <h2><BookOpen size={24} aria-hidden /> مديونات العمارة</h2>
        <button className="btn gold" disabled={!rows} onClick={() => open({ kind: 'new' })}>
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
            <div className="actions">
              <button className="btn ghost sm" onClick={() => open({ kind: 'increase', debt: d })}>
                <Plus size={16} aria-hidden /> زيادة الدين
              </button>
              {cents(d.remaining) > 0 ?
                <button className="btn gold sm" onClick={() => open({ kind: 'deduct', debt: d })}>
                  <Minus size={16} aria-hidden /> تسجيل خصم
                </button> : <strong className="inc">مسدّدة</strong>}
            </div>
          </div>
          <dl className="debt-amounts">
            <div><dt>المبلغ الأصلي</dt><dd><bdi>{amount(d.original_amount)}</bdi></dd></div>
            <div><dt>الزيادات</dt><dd><bdi>{money(sumCents(d.increases) / 100)}</bdi></dd></div>
            <div><dt>الخصومات</dt><dd><bdi>{money(sumCents(d.deductions) / 100)}</bdi></dd></div>
            <div><dt>المتبقي له</dt><dd className="inc"><bdi>{amount(d.remaining)}</bdi></dd></div>
          </dl>
          <div className="debt-footer">
            {d.increases.length > 0 && (
              <details>
                <summary><History size={16} aria-hidden /> سجل الزيادات ({d.increases.length})</summary>
                <ul>
                  {d.increases.map(x => (
                    <li key={x.id}>
                      <div><bdi>{fmtDate(x.date)}</bdi> · {x.author}<div>{x.reason}</div></div>
                      <div className="debt-line-actions">
                        <bdi>{amount(x.amount)}</bdi>
                        <button className="btn sm debt-remove" onClick={() => askRemoval({ debt: d, increase: x })}>
                          <Undo2 size={16} aria-hidden /> حذف الزيادة
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            )}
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
      {dialog && <DebtDialog mode={dialog} close={() => open(null)}
        saved={() => {
          if (dialog.kind === 'new') { search(''); select('all'); }
          if (dialog.kind === 'increase' && filter === 'settled') select('all');
          notify(dialog.kind === 'new' ? 'تم تسجيل المديونية'
            : dialog.kind === 'increase' ? 'تمت زيادة الدين' : 'تم تسجيل الخصم');
          open(null);
          setRows(null);
          void load();
        }} />}
    </div>
  );
}

function DebtDialog({ mode, saved, close }: { mode: DialogMode; saved: () => void; close: () => void }) {
  const debt = mode.kind === 'new' ? null : mode.debt;
  const deduct = mode.kind === 'deduct';
  const increase = mode.kind === 'increase';
  const ref = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const keys = useRef(new Map<string,string>());
  const [value, change] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const [category, setCategory] = useState('');
  const [date, setDate] = useState(() => debt && debt.paid_on > today() ? debt.paid_on : today());
  const similar = mode.kind === 'deduct'
    ? mode.debt.deductions.find(x => x.deducted_on === date && x.category === category && cents(x.amount) === cents(value))
    : mode.kind === 'increase'
      ? mode.debt.increases.find(x => x.date === date && cents(x.amount) === cents(value))
      : undefined;
  const maxIncrease = mode.kind === 'increase' ? Math.max(0, maxTotal * 100 - cents(mode.debt.amount)) / 100 : maxTotal;
  const after = mode.kind === 'deduct' ? cents(mode.debt.remaining) - cents(value)
    : mode.kind === 'increase' ? cents(mode.debt.remaining) + cents(value) : 0;
  const overLimit = mode.kind === 'increase' && cents(mode.debt.amount) + cents(value) > maxTotal * 100;
  const invalid = (deduct && after < 0) || overLimit;
  useEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || invalid) return;
    if (similar && !window.confirm(deduct
      ? 'سُجّل خصم بنفس المبلغ والبند والتاريخ. هل تريد تسجيل خصم إضافي؟'
      : 'سُجّلت زيادة بنفس المبلغ والتاريخ. هل تريد تسجيل زيادة إضافية؟')) return;
    const fields = new FormData(event.currentTarget);
    const data = { ...Object.fromEntries(fields), amount: Number(value),
      ...(debt ? { expected_remaining: debt.remaining, confirm_similar_id: similar?.id } : {}) };
    const key = JSON.stringify(data);
    if (!keys.current.has(key)) keys.current.set(key,crypto.randomUUID());
    pending.current = true;
    setBusy(true);
    fail('');
    try {
      const path = mode.kind === 'deduct' ? endpoint + '/' + mode.debt.id + '/deductions'
        : mode.kind === 'increase' ? endpoint + '/' + mode.debt.id + '/increases' : endpoint;
      await api(path, {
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
        <h3 id="debt-dialog-title">{mode.kind === 'deduct' ? 'تسجيل خصم من رصيد ' + mode.debt.name
          : mode.kind === 'increase' ? 'زيادة دين ' + mode.debt.name : 'إضافة مديونية'}</h3>
        {debt ? (
          <>
            <div>{debt.reason} · المتبقي <bdi>{amount(debt.remaining)}</bdi></div>
            {deduct && (
              <label>نوع الخصم
                <select className="input" name="category" required value={category} onChange={e => setCategory(e.target.value)}>
                  <option value="" disabled>اختر نوع الخصم</option>
                  <option value="services">خدمات</option><option value="water">مياه</option>
                </select>
              </label>
            )}
          </>
        ) : <label>اسم الشخص<input className="input" name="name" maxLength={120} required /></label>}
        <label>{deduct ? 'مبلغ الخصم (₪)' : increase ? 'مبلغ الزيادة (₪)' : 'المبلغ المدفوع (₪)'}
          <input className="input" type="number" inputMode="decimal" min=".01" step=".01"
            max={mode.kind === 'deduct' ? mode.debt.remaining : increase ? maxIncrease : maxTotal}
            required value={value} onChange={e => change(e.target.value)} />
        </label>
        <label>{deduct ? 'تاريخ الخصم' : increase ? 'تاريخ الزيادة' : 'تاريخ الدفع'}
          <input className="input" type="date" name="date" min={debt?.paid_on}
            value={date} onChange={e => setDate(e.target.value)} required />
        </label>
        <label>{deduct ? 'تفاصيل الخصم (اختياري)' : increase ? 'سبب الزيادة' : 'سبب الدفع'}
          <input className="input" name="reason" maxLength={300} required={!deduct}
            placeholder={deduct ? 'مثال، خدمات شهر آذار' : increase ? 'مثال، صيانة إضافية للمصعد' : 'مثال، صيانة مضخة المياه'} />
        </label>
        {similar && <div role="alert" className="alert err">
          {deduct ? 'يوجد خصم مماثل بتاريخ ' : 'توجد زيادة مماثلة بتاريخ '}
          <bdi>{fmtDate(date)}</bdi> بقيمة <bdi>{amount(similar.amount)}</bdi>
          {similar.reason && ' مقابل ' + similar.reason}.
          {deduct ? ' تأكد أن هذا خصم إضافي قبل المتابعة.' : ' تأكد أن هذه زيادة إضافية قبل المتابعة.'}
        </div>}
        {debt && value && (deduct
          ? (after < 0 ? <strong className="exp">المبلغ أكبر من الرصيد المتبقي.</strong>
            : <strong>المتبقي بعد الخصم <bdi>{money(after / 100)}</bdi></strong>)
          : (overLimit ? <strong className="exp">المبلغ الإجمالي يتجاوز الحد الأقصى المسموح به.</strong>
            : <strong>المتبقي بعد الزيادة <bdi>{money(after / 100)}</bdi></strong>))}
        {error && <div className="alert err" role="alert">{error}</div>}
        <div className="actions">
          <button type="submit" disabled={busy || invalid} className="btn gold">
            {deduct ? 'تأكيد الخصم' : increase ? 'تأكيد الزيادة' : 'حفظ المديونية'}
          </button>
          <button type="button" disabled={busy} className="btn ghost" onClick={close}>إلغاء</button>
        </div>
      </form>
    </dialog>
  );
}

function RemovalDialog({debt, deduction, increase, close, done}: Removal & {
  close: () => void;
  done: (stale?: string) => Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState('');
  const afterIncreaseUndo = increase ? cents(debt.remaining) - cents(increase.amount) : 0;
  const blocked = Boolean(increase && afterIncreaseUndo < 0);
  useEffect(() => {
    const modal = ref.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  async function remove() {
    if (pending.current || blocked) return;
    pending.current = true;
    setBusy(true);
    fail('');
    try {
      const path = endpoint + '/' + debt.id + (deduction
        ? '/deductions/' + deduction.id
        : increase ? '/increases/' + increase.id : '');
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
      <h3 id="remove-debt-title">{deduction ? 'حذف الخصم؟' : increase ? 'حذف الزيادة؟' : 'حذف المديونية كاملة؟'}</h3>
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
        ) : increase ? (
          <>
            <p><bdi>{fmtDate(increase.date)}</bdi> · {increase.author} · {increase.reason}</p>
            <p>سيُخصم <bdi>{amount(increase.amount)}</bdi> من إجمالي المديونية.</p>
            <div className="st">المتبقي الآن <bdi>{amount(debt.remaining)}</bdi></div>
            {blocked
              ? <p className="exp">لا يمكن حذف الزيادة لأن الخصومات تتجاوز الرصيد المتبقي بعد الحذف.</p>
              : <div className="st inc">المتبقي بعد الحذف <bdi>{money(afterIncreaseUndo / 100)}</bdi></div>}
          </>
        ) : (
          <>
            <p><bdi>{fmtDate(debt.paid_on)}</bdi> · {debt.reason}</p>
            <div className="st">المبلغ الأصلي <bdi>{amount(debt.original_amount)}</bdi></div>
            {debt.increases.length > 0 && (
              <>
                <div className="st">الزيادات <bdi>{money(sumCents(debt.increases) / 100)}</bdi></div>
                <div className="st">إجمالي المديونية <bdi>{amount(debt.amount)}</bdi></div>
              </>
            )}
            {debt.deductions.length > 0 && (
              <div className="st">الخصومات <bdi>{money(sumCents(debt.deductions) / 100)}</bdi></div>
            )}
            <div className="st">المتبقي له <bdi>{amount(debt.remaining)}</bdi></div>
            <p className="exp">{debt.deductions.length && debt.increases.length
              ? 'سيُحذف هذا السجل وكل زياداته (' + debt.increases.length + ') وخصوماته (' + debt.deductions.length + ') نهائيًا.'
              : debt.deductions.length
                ? 'سيُحذف هذا السجل وكل خصوماته (' + debt.deductions.length + ') نهائيًا.'
                : debt.increases.length
                  ? 'سيُحذف هذا السجل وكل زياداته (' + debt.increases.length + ') نهائيًا.'
                  : 'سيُحذف هذا السجل نهائيًا.'}</p>
          </>
        )}
      </div>
      {error && <div className="alert err" role="alert">{error}</div>}
      <div className="actions">
        <button className="btn ghost" disabled={busy} onClick={close}>إلغاء</button>
        <button className="btn danger" disabled={busy || blocked} onClick={remove}>
          {busy ? 'جارٍ الحذف…' : deduction ? 'تأكيد حذف الخصم' : increase ? 'تأكيد حذف الزيادة' : 'تأكيد حذف المديونية'}
        </button>
      </div>
    </dialog>
  );
}
