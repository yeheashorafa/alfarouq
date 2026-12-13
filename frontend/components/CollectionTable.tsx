import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import { api } from '@/lib/api';
import { money } from '@/lib/format';
import { base, path, sum, type Period, type Charge, type Run } from '@/lib/operations';
import type { Post } from './DepartmentPanel';

type Unit = Period['unit'];
type Price = { unit: Unit; setUnit: (u: Unit) => void; rate: string; setRate: (s: string) => void; disabled?: boolean };
const unitName = { month: 'الخدمات', m3: 'الكوب', kg: 'الكيلو' };
export function PriceFields({ unit, setUnit, rate, setRate, disabled }: Price) {
  return (
    <>
      {unit !== 'month' && (
        <label>
          وحدة القياس
          <select className="input" disabled={disabled} value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
            <option value="m3">كوب</option>
            <option value="kg">كيلو</option>
          </select>
        </label>
      )}
      <label>
        {unit === 'month' ? 'الاشتراك الشهري' : 'سعر ' + unitName[unit]} (₪)
        <input
          className="input"
          type="number"
          inputMode="decimal"
          min=".01"
          max="10000000"
          step=".01"
          required
          disabled={disabled}
          value={rate}
          onChange={(e) => setRate(e.target.value)}
        />
      </label>
    </>
  );
}

function PeriodPrice({ p, busy, run, onPending }: {
  p: Period; busy: boolean; run: Run; onPending: (v: boolean) => void;
}) {
  const [unit, setUnit] = useState(p.unit),
    [rate, setRate] = useState(p.rate);
  const changed = Number(rate) !== Number(p.rate) || p.unit !== unit;
  useEffect(() => { onPending(changed); }, [onPending, changed]);
  if (p.status === 'closed')
    return (
      <strong>
        فترة مغلقة · سعر {unitName[p.unit]} {money(Number(p.rate))}
      </strong>
    );
  return (
    <form
      className="period-picker price-row"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!changed || !confirm('تطبيق السعر على كل العائلات في هذه الفترة فقط وإعادة حساب المستحقات؟'))
          return;
        await run(
          () =>
            api(base + '/period/' + p.id + '/rate', {
              method: 'PATCH',
              body: { unit, rate: Number(rate), expected_rate: p.rate },
            }),
          'تم تطبيق السعر على الكشف'
        );
      }}
    >
      <PriceFields disabled={busy} {...{ unit, setUnit, rate, setRate }} />
      {changed ? (
        <div className="actions">
          <button className="btn gold sm" disabled={busy}>
            تطبيق على الجميع
          </button>
          <button
            className="btn ghost sm"
            type="button"
            onClick={() => {
              setRate(p.rate);
              setUnit(p.unit);
            }}
          >
            تراجع
          </button>
        </div>
      ) : (
        <span className="muted">سعر موحّد لهذه الفترة</span>
      )}
    </form>
  );
}

type Props = {
  period: Period;
  rows: Charge[];
  services: boolean;
  manager: boolean;
  admin: boolean;
  last: boolean;
  busy: boolean;
  run: Run;
  post: Post;
  error: string;
  onDraft?: (v: boolean) => void;
};
const missing = (r: Charge) => r.previous_reading !== null && r.current_reading === null;
const settled = (r: Charge) => !missing(r) && !Number(r.current_remaining) && Number(r.paid) > 0;
function state(r: Charge) {
  if (missing(r)) return 'missing';
  if (settled(r)) return 'paid';
  if (!Number(r.remaining)) return 'zero';
  return Number(r.paid) > 0 ? 'partial' : 'unpaid';
}
export function PeriodPanel({
  period: p,
  rows,
  services,
  manager,
  admin,
  last,
  busy,
  run,
  post,
  error,
  onDraft,
}: Props) {
  const [search, find] = useState(''),
    [filter, select] = useState(''),
    [correct, allow] = useState(false);
  const [paying, pay] = useState<Charge | null>(null);
  const [drafts, edit] = useState<Record<number, string>>({});
  const open = p.status === 'open',
    editable = open || (admin && correct);
  const visible = rows.filter(
    (r) =>
      (r.family_name + ' ' + r.reference_code).includes(search.trim()) &&
      (!filter ||
        (filter === 'debt'
          ? Number(r.previous_remaining) > 0
          : filter === 'unpaid'
            ? Number(r.current_remaining) > 0
            : state(r) === filter))
  );
  const pending = Object.keys(drafts).length;
  const [changingPrice, setChangingPrice] = useState(false);
  const hasDraft = !!pending || changingPrice;
  useEffect(() => {
    onDraft?.(hasDraft);
    if (!hasDraft) return;
    const protect = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', protect);
    return () => {
      window.removeEventListener('beforeunload', protect);
      onDraft?.(false);
    };
  }, [onDraft, hasDraft]);
  const periodName = services ? 'الشهر' : 'الأسبوع';
  const waiting = rows.filter(missing).length;
  const totalUnits = rows.reduce((a, r) => a + Math.round(Number(r.consumption) * 1000), 0) / 1000;
  return (
    <>
      <section className="card collection-summary">
        <div className="head">
          <h3>كشف {periodName}</h3>
          <span className="muted">
            {rows.length} عائلة{!services && ' · ' + totalUnits + ' ' + (p.unit === 'kg' ? 'كيلو' : 'كوب')}
          </span>
        </div>
        <div className="totals">
          <div>
            <span>دفعوا عن {periodName}</span>
            <bdi>{rows.filter(settled).length}</bdi>
          </div>
          <div>
            <span>قيمة {periodName}</span>
            <bdi>{money(sum(rows, 'amount'))}</bdi>
          </div>
          <div>
            <span>المحصّل</span>
            <bdi>{money(sum(rows, 'paid'))}</bdi>
          </div>
          <div>
            <span>المتبقي مع الديون</span>
            <bdi>{money(sum(rows, 'remaining'))}</bdi>
          </div>
        </div>
        <div className="period-context">
          <span>المتبقي من الديون السابقة {money(sum(rows, 'previous_remaining'))}</span>
          {!!sum(rows, 'adjustment') && <span>تسويات {money(sum(rows, 'adjustment'))}</span>}
          {!!waiting && (
            <button className="text-action" onClick={() => select('missing')}>
              بانتظار {waiting} قراءة
            </button>
          )}
          {!!pending && <span className="exp">قراءات غير محفوظة ({pending})</span>}
        </div>
        <PeriodPrice p={p} onPending={setChangingPrice} busy={busy || !!pending} run={run} key={p.rate + p.unit + p.status} />
        {!open && admin && (
          <label className="check">
            <input type="checkbox" checked={correct} onChange={(e) => allow(e.target.checked)} />
            تصحيح إداري للفترة المغلقة مع إعادة حساب الترحيل
          </label>
        )}
      </section>
      <section className="card collection-register">
        <div className="register-filters">
          <label>
            بحث عن عائلة
            <input
              type="search"
              className="input"
              placeholder="الاسم أو رقم الشقة"
              value={search}
              onChange={(e) => find(e.target.value)}
            />
          </label>
          <label>
            حالة السداد
            <select className="input" value={filter} onChange={(e) => select(e.target.value)}>
              <option value="">كل العائلات</option>
              <option value="paid">دفع</option>
              <option value="unpaid">لم يدفع كامل المبلغ</option>
              <option value="partial">دفع جزئي</option>
              <option value="debt">عليه دين سابق</option>
              {!services && <option value="missing">بانتظار القراءة</option>}
              <option value="zero">لا مستحق</option>
            </select>
          </label>
        </div>
        {editable && !!visible.length && (
          <small className="register-hint muted">اضغط على حالة الدفع لتسجيل دفعة، وعلى اسم العائلة للتفاصيل.</small>
        )}
        {!!visible.length && (
          <table
            className={'collection-table ' + (services ? 'monthly' : 'weekly')}
            aria-label={'كشف ' + periodName}
          >
            <thead>
              <tr>
                <th scope="col">العائلة</th>
                {!services && (
                  <>
                    <th scope="col">السابقة</th>
                    <th scope="col">الحالية</th>
                    <th scope="col">الاستهلاك</th>
                    <th scope="col">سعر {unitName[p.unit]}</th>
                  </>
                )}
                <th scope="col">{services ? 'الخدمات' : 'المبلغ'}</th>
                <th scope="col">الدفع</th>
              </tr>
            </thead>
            {visible.map((r) => (
              <FamilyRow
                key={r.id}
                {...{ r, p, services, editable, busy: busy || changingPrice, manager, run, post }}
                pay={() => pay(r)}
                current={drafts[r.id] ?? r.current_reading ?? ''}
                update={(value) =>
                  edit((prev) => {
                    const next = { ...prev };
                    if (value === (r.current_reading ?? '')) delete next[r.id];
                    else next[r.id] = value;
                    return next;
                  })
                }
              />
            ))}
          </table>
        )}
        {!visible.length && (
          <p className="empty">
            {rows.length ? 'لا توجد عائلات مطابقة.' : 'أضف الأسماء من تبويب العائلات ليظهر الكشف هنا.'}
          </p>
        )}
      </section>
      {paying && <PayDialog row={paying} busy={busy} post={post} close={() => pay(null)} error={error} />}
      {(open || (admin && last)) && (
        <div className="actions">
          <button
            className="btn ghost"
            disabled={busy || hasDraft}
            onClick={async () => {
              if (
                confirm(open ? 'تأكيد إغلاق الفترة؟' : 'إعادة فتح الفترة؟') &&
                (await run(() =>
                  api(base + '/period/' + p.id + '/status', { body: { status: open ? 'closed' : 'open' } })
                ))
              )
                allow(false);
            }}
          >
            {open ? 'حفظ وإغلاق الفترة' : 'إعادة فتح الفترة'}
          </button>
        </div>
      )}
    </>
  );
}

function FamilyRow({
  r,
  p,
  services,
  editable,
  busy,
  manager,
  run,
  post,
  pay,
  current,
  update,
}: Pick<Props, 'services' | 'busy' | 'manager' | 'run' | 'post'> & {
  r: Charge;
  p: Period;
  editable: boolean;
  pay: () => void;
  current: string;
  update: (v: string) => void;
}) {
  const [more, toggle] = useState(false);
  const dirty = !services && current !== (r.current_reading ?? '');
  const usage = Math.round(Number(current) * 1000) - Math.round(Number(r.previous_reading) * 1000);
  const valid =
    current !== '' &&
    usage >= 0 &&
    Number(current) <= 1e10 &&
    Number(Number(current).toFixed(3)) === Number(current);
  const amount =
    dirty && valid
      ? Number((BigInt(usage) * BigInt(Math.round(Number(p.rate) * 100)) + 500n) / 1000n) / 100
      : Number(r.amount);
  const due = Number(r.remaining),
    past = Number(r.previous_remaining),
    paid = settled(r);
  const canPay = editable && !dirty && due > 0;
  const save = async (note: string) => {
    const ok = await run(() =>
      api(path(r), {
        method: 'PATCH',
        body: {
          current_reading: services ? null : Number(current),
          note,
          expected_reading: r.current_reading,
          expected_note: r.note,
        },
      })
    );
    if (ok) update(r.current_reading ?? '');
  };
  return (
    <tbody className="family-entry">
      <tr className="entry-main">
        <th scope="row" className="family-name">
          <button className="text-action family-toggle" aria-expanded={more} onClick={() => toggle(!more)}>
            {r.family_name} {r.reference_code && <small>· {r.reference_code}</small>}
            <ChevronDown size={14} aria-hidden />
          </button>
          {past > 0 && <small className="exp">دين سابق {money(past)}</small>}
          {Number(r.adjustment) !== 0 && <small>تسوية {money(Number(r.adjustment))}</small>}
          {Number(r.paid) > 0 && due > past && <small>متبقٍ {money(due)}</small>}
        </th>
        {!services && (
          <>
            <td className="prior-reading">{r.previous_reading}</td>
            <td className="new-reading">
              {editable ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (valid && dirty && !busy) void save(r.note);
                  }}
                >
                  <input
                    type="number"
                    inputMode="decimal"
                    aria-label="القراءة الحالية"
                    className="input"
                    min={Number(r.previous_reading)}
                    step=".001"
                    max="10000000000"
                    value={current}
                    required
                    placeholder="أدخل"
                    disabled={busy}
                    onChange={(e) => update(e.target.value)}
                  />
                  {dirty && (
                    <div className="reading-save">
                      <button className="text-action" disabled={!valid || busy}>
                        حفظ
                      </button>
                      <button
                        type="button"
                        className="text-action"
                        aria-label="تراجع عن القراءة"
                        onClick={() => update(r.current_reading ?? '')}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  )}
                </form>
              ) : (
                (r.current_reading ?? '—')
              )}
              {dirty && !valid && <small className="exp">تحقق من القراءة</small>}
            </td>
            <td className="used-units">{valid ? (usage / 1000).toFixed(3) : '—'}</td>
            <td className="row-rate">{money(Number(p.rate))}</td>
          </>
        )}
        <td className="row-amount">
          <bdi>{!services && !valid ? '—' : money(amount)}</bdi>
          {dirty && valid && <small>قبل الحفظ</small>}
        </td>
        <td className="row-payment">
          <button
            className={'pay-button ' + (paid ? 'done' : !due && !missing(r) ? 'none' : 'due')}
            title={canPay ? 'تسجيل دفعة' : ''}
            disabled={!canPay || busy}
            onClick={pay}
          >
            {paid ? (
              <>
                <Check size={15} aria-hidden />
                دفع
              </>
            ) : !due && !missing(r) ? (
              'لا مستحق'
            ) : Number(r.paid) > 0 ? (
              'دفع جزئي'
            ) : (
              'لم يدفع'
            )}
          </button>
          {canPay && (paid || missing(r)) && (
            <button className="text-action pay-link" disabled={busy} onClick={pay}>
              سداد الدين
            </button>
          )}
        </td>
      </tr>
      {more && (
        <tr>
          <td colSpan={services ? 3 : 7} className="entry-extra">
            <div className="period-context">
              <span>السابق {money(Number(r.previous_due))}</span>
              <span>المدفوع {money(Number(r.paid))}</span>
              <span>باقي الفترة {money(Number(r.current_remaining))}</span>
              <strong>المتبقي {money(due)}</strong>
            </div>
            {editable ? (
              <>
                <form
                  className="period-picker"
                  key={r.note}
                  onSubmit={(e) => {
                    e.preventDefault();
                    void save(String(new FormData(e.currentTarget).get('note') || ''));
                  }}
                >
                  <label>
                    ملاحظات
                    <input className="input" name="note" maxLength={300} defaultValue={r.note} />
                  </label>
                  <button className="btn sm ghost" disabled={busy || (!services && !valid)}>
                    حفظ السجل
                  </button>
                </form>
                {manager && (
                  <details>
                    <summary>تسوية أو دعم</summary>
                    <form
                      className="period-picker"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const form = e.currentTarget,
                          data = new FormData(form);
                        if (
                          await post(
                            path(r) + '/adjustment',
                            {
                              amount: Number(data.get('value')) * Number(data.get('sign')),
                              reason: data.get('reason'),
                            },
                            'تم تسجيل تسوية غير نقدية'
                          )
                        )
                          form.reset();
                      }}
                    >
                      <label>
                        نوع التسوية
                        <select className="input" name="sign">
                          <option value="-1">تخفيض أو دعم</option>
                          <option value="1">زيادة المستحق</option>
                        </select>
                      </label>
                      <label>
                        مبلغ التسوية
                        <input
                          className="input"
                          name="value"
                          type="number"
                          required
                          step=".01"
                          min=".01"
                          max="10000000"
                        />
                      </label>
                      <label>
                        سبب التسوية
                        <input className="input" name="reason" required minLength={3} maxLength={200} />
                      </label>
                      <button className="btn sm ghost" disabled={busy || dirty}>
                        تسجيل تسوية
                      </button>
                    </form>
                  </details>
                )}
              </>
            ) : (
              r.note
            )}
          </td>
        </tr>
      )}
    </tbody>
  );
}

function PayDialog({
  row: r,
  busy,
  post,
  close,
  error,
}: Pick<Props, 'busy' | 'post' | 'error'> & { row: Charge; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [partial, setPartial] = useState(false);
  const [attempted, attempt] = useState(false);
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const current = Number(r.current_remaining),
    prior = Number(r.previous_remaining),
    due = Number(r.remaining);
  const pay = async (allocation: 'current' | 'full' | 'oldest', amount: number) => {
    attempt(true);
    if (
      await post(
        path(r) + '/payment',
        { allocation, amount, expected_remaining: r.remaining, expected_previous: r.previous_remaining },
        'تم تسجيل الدفعة'
      )
    )
      close();
  };
  return (
    <dialog
      ref={ref}
      aria-labelledby="pay-title"
      className="pay-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="head">
        <h3 id="pay-title">
          تسجيل دفعة · {r.family_name} {r.reference_code}
        </h3>
        <button className="text-action" onClick={close} disabled={busy} aria-label="إغلاق">
          <X size={21} />
        </button>
      </div>
      {attempted && error && (
        <p className="alert err" role="alert">
          {error}
        </p>
      )}
      {prior > 0 && (
        <p className="alert err">
          على العائلة دين سابق بقيمة <strong>{money(prior)}</strong>
        </p>
      )}
      {missing(r) ? (
        <p>لم تُسجّل القراءة بعد. المبلغ الظاهر للدين السابق فقط.</p>
      ) : (
        <div className="st">
          <span>المتبقي من الفترة الحالية</span>
          <bdi>{money(current)}</bdi>
        </div>
      )}
      <div className="st">
        <strong>إجمالي المتبقي</strong>
        <bdi>{money(due)}</bdi>
      </div>
      <div className="payment-options">
        {prior > 0 && current > 0 && (
          <button
            className="btn ghost"
            disabled={busy || current > 1e7}
            onClick={() => void pay('current', current)}
          >
            دفع الحالي فقط · {money(current)}
            <small>يبقى الدين السابق {money(prior)}</small>
          </button>
        )}
        <button className="btn gold" disabled={busy || due > 1e7} onClick={() => void pay('full', due)}>
          {prior ? 'سداد الكل' : 'تأكيد الدفع'} · {money(due)}
        </button>
        <button
          className="text-action"
          disabled={busy}
          aria-expanded={partial}
          onClick={() => setPartial(!partial)}
        >
          دفع مبلغ آخر
        </button>
        {partial && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void pay('oldest', Number(new FormData(e.currentTarget).get('amount')));
            }}
          >
            <label>
              المبلغ المستلم
              <input
                className="input"
                name="amount"
                type="number"
                inputMode="decimal"
                step=".01"
                min=".01"
                max={Math.min(1e7, due)}
                required
              />
            </label>
            {prior > 0 && <small className="muted">يُخصم هذا المبلغ من الدين الأقدم أولًا.</small>}
            <button className="btn gold" disabled={busy}>
              تسجيل دفعة
            </button>
          </form>
        )}
      </div>
    </dialog>
  );
}
