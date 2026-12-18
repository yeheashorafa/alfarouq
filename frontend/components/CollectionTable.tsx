import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, Search, X } from 'lucide-react';
import { api } from '@/lib/api';
import { money } from '@/lib/format';
import { base, path, sum, type Period, type Charge, type Run } from '@/lib/operations';
import type { Post } from './DepartmentPanel';

type Unit = Period['unit'];
type Price = {
  unit: Unit;
  setUnit: (u: Unit) => void;
  rate: string;
  setRate: (s: string) => void;
  disabled?: boolean;
};
const unitName = { month: 'الخدمات', m3: 'الكوب', kg: 'الكيلو' };
export function PriceFields({ unit, setUnit, rate, setRate, disabled }: Price) {
  return (
    <>
      {unit !== 'month' && (
        <label>
          الوحدة
          <select
            className="input"
            disabled={disabled}
            value={unit}
            onChange={(e) => setUnit(e.target.value as Unit)}
          >
            <option value="m3">كوب</option>
            <option value="kg">كيلو</option>
          </select>
        </label>
      )}
      <label>
        سعر {unitName[unit]} <span className="rate-currency">(₪)</span>
        <input
          className="input"
          type="number"
          lang="en"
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

function PeriodPrice({
  p,
  busy,
  run,
  onPending,
}: {
  p: Period;
  busy: boolean;
  run: Run;
  onPending: (v: boolean) => void;
}) {
  const [unit, setUnit] = useState(p.unit),
    [rate, setRate] = useState(p.rate);
  const changed = Number(rate) !== Number(p.rate) || p.unit !== unit;
  useEffect(() => {
    onPending(changed);
  }, [onPending, changed]);
  if (p.status === 'closed')
    return (
      <strong>
        سعر {unitName[p.unit]} {money(Number(p.rate))}
      </strong>
    );
  return (
    <form
      className="price-row"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!changed || !confirm('تطبيق السعر الجديد على كل العائلات في هذا الكشف فقط؟')) return;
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
      {changed && (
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
      )}
    </form>
  );
}

export function SheetHeader({ unit }: { unit: Unit }) {
  const services = unit === 'month';
  return (
    <thead>
      <tr>
        <th scope="col">اسم العائلة</th>
        {!services && (
          <>
            <th scope="col">السابقة</th>
            <th scope="col">القراءة</th>
            <th scope="col">الاستهلاك</th>
            <th scope="col">سعر {unitName[unit]}</th>
          </>
        )}
        <th scope="col">{services ? 'سعر الخدمات' : 'المبلغ'}</th>
        <th scope="col">الدفع</th>
      </tr>
    </thead>
  );
}

export function SheetStats({ count, rows }: { count: number; rows?: Charge[] }) {
  const paid = rows?.filter(settled).length;
  const due = rows?.filter((r) => missing(r) || Number(r.current_remaining) > 0).length;
  return (
    <section className="card sheet-stats" aria-label="إحصائيات الكشف">
      <div>
        <span>العائلات</span>
        <bdi>{count}</bdi>
      </div>
      <div className="inc">
        <span>دفع</span>
        <bdi>{paid ?? '—'}</bdi>
      </div>
      <div className="exp">
        <span>لم يدفع</span>
        <bdi>{due ?? '—'}</bdi>
      </div>
      <div>
        <span>المحصّل</span>
        <bdi>{rows ? money(sum(rows, 'paid')) : '—'}</bdi>
      </div>
      <div>
        <span>المتبقي مع الديون</span>
        <bdi>{rows ? money(sum(rows, 'remaining')) : '—'}</bdi>
      </div>
    </section>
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
  familyActions: (id: number) => React.ReactNode;
  picker: React.ReactNode;
  add: React.ReactNode;
  exports: React.ReactNode;
};
const missing = (r: Charge) => r.department !== 'services' && r.current_reading === null;
const settled = (r: Charge) => !missing(r) && !Number(r.current_remaining) && Number(r.paid) > 0;
function state(r: Charge) {
  if (missing(r)) return 'missing';
  if (settled(r)) return 'paid';
  if (!Number(r.remaining)) return 'zero';
  return Number(r.paid) > 0 ? 'partial' : 'unpaid';
}
type Reading = { previous: string; current: string };
type ReadingDraft = { readings: Reading[]; source: Charge; rate: string };
function readingsOf(r: Charge): Reading[] {
  return r.fills?.length
    ? r.fills.map(x => ({previous:x.previous_reading, current:x.current_reading}))
    : [{previous:r.previous_reading ?? '', current:r.current_reading ?? ''}];
}
function measure({previous,current}: Reading) {
  const ticks = Math.round(Number(current)*1000) - Math.round(Number(previous)*1000);
  const valid = ticks >= 0 && [previous,current].every(value =>
    value !== '' && Number(value) >= 0 && Number(value) <= 1e10 &&
    Number(Number(value).toFixed(3)) === Number(value));
  return {previous,current,ticks,valid};
}

// Meter ticks times tariff cents have five decimal places.
function fillAmount(raw: bigint) {
  const digits = raw.toString().padStart(6,'0');
  const fraction = digits.slice(-5).replace(/0+$/,'').padEnd(2,'0');
  return digits.slice(0,-5) + '.' + fraction + ' ₪';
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
  familyActions,
  picker,
  add,
  exports,
}: Props) {
  const [searching, showSearch] = useState(false);
  const [search, find] = useState(''),
    [filter, select] = useState(''),
    [correct, allow] = useState(false);
  const [paying, pay] = useState<Charge | null>(null);
  const [undoing, undo] = useState<Charge | null>(null);
  const [drafts, edit] = useState<Record<number, ReadingDraft>>({});
  const open = p.status === 'open',
    editable = open || (admin && correct);
  const visible = rows.filter(
    (r) =>
      r.family_name.includes(search.trim()) &&
      (!filter ||
        (filter === 'debt'
          ? Number(r.previous_remaining) > 0
          : filter === 'unpaid'
            ? missing(r) || Number(r.current_remaining) > 0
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
  return (
    <>
      <SheetStats count={rows.length} rows={rows} />
      <section className="card collection-register">
        <div className="sheet-bar">
          {picker}
          <PeriodPrice
            p={p}
            onPending={setChangingPrice}
            busy={busy || !!pending}
            run={run}
            key={p.rate + p.unit + p.status}
          />
          {add}
          {!!rows.length && (
            <button
              type="button"
              className="btn ghost sm sheet-search"
              aria-expanded={searching}
              aria-label="بحث وتصفية"
              onClick={() => {
                if (searching) {
                  find('');
                  select('');
                }
                showSearch(!searching);
              }}
            >
              {searching ? <X size={18} aria-hidden /> : <Search size={18} aria-hidden />}
            </button>
          )}
        </div>
        {!open && admin && (
          <label className="check admin-correct">
            <input
              type="checkbox"
              disabled={busy || !!pending}
              checked={correct}
              onChange={(e) => allow(e.target.checked)}
            />
            السماح بتعديل هذا الكشف المغلق
          </label>
        )}
        {searching && (
          <div className="register-filters">
            <label>
              بحث عن عائلة
              <input
                type="search"
                className="input"
                placeholder="اسم العائلة"
                value={search}
                onChange={(e) => find(e.target.value)}
              />
            </label>
            <label>
              حالة السداد
              <select className="input" value={filter} onChange={(e) => select(e.target.value)}>
                <option value="">كل العائلات</option>
                <option value="paid">دفع</option>
                <option value="unpaid">لم يدفع أو دفع جزءًا</option>
                <option value="partial">دفع جزئي</option>
                <option value="debt">عليه دين سابق</option>
                {!services && <option value="missing">بانتظار القراءة</option>}
                <option value="zero">لا مستحق</option>
              </select>
            </label>
          </div>
        )}
        {!!pending && (
          <div className="sheet-pending">
            <span>قراءات غير محفوظة ({pending})</span>
            {visible.length < rows.length && (
              <button
                className="text-action"
                onClick={() => {
                  find('');
                  select('');
                }}
              >
                عرض الكل
              </button>
            )}
          </div>
        )}
        <table
          className={'collection-table ' + (services ? 'monthly' : p.department === 'water_external' ? 'weekly external' : 'weekly')}
          aria-label={'كشف ' + periodName}
        >
          <SheetHeader unit={p.unit} />
          {visible.map((r) => (
            <FamilyRow
              key={r.id}
              {...{ r, p, services, editable, busy: busy || changingPrice, manager, run, post }}
              familyActions={familyActions}
              pay={() => pay(r)}
              undo={() => undo(r)}
              draft={drafts[r.id]}
              update={(readings) =>
                edit(prev => {
                  const next = { ...prev };
                  const source = prev[r.id]?.source ?? r;
                  if (!readings || JSON.stringify(readings) === JSON.stringify(readingsOf(source))) delete next[r.id];
                  else next[r.id] = { readings, source, rate:prev[r.id]?.rate ?? p.rate };
                  return next;
                })
              }
            />
          ))}
        </table>
        {!visible.length && (
          <p className="sheet-start">
            {rows.length
              ? 'لا توجد عائلات مطابقة.'
              : open
                ? 'اضغط «إضافة عائلة» لكتابة أول اسم.'
                : 'لا توجد عائلات في هذا الكشف.'}
          </p>
        )}
        {!!rows.length && (
          <div className="sheet-totals">
            <span>
              مجموع {periodName} <bdi>{money(sum(rows, 'amount'))}</bdi>
            </span>
            {!!sum(rows, 'previous_remaining') && (
              <span>
                دين سابق متبقٍ <bdi>{money(sum(rows, 'previous_remaining'))}</bdi>
              </span>
            )}
            {!!sum(rows, 'adjustment') && (
              <span>
                تعديلات <bdi>{money(sum(rows, 'adjustment'))}</bdi>
              </span>
            )}
            {!!waiting && (
              <button
                className="text-action"
                onClick={() => {
                  showSearch(true);
                  find('');
                  select('missing');
                }}
              >
                باقي {waiting} قراءة
              </button>
            )}
          </div>
        )}
      </section>
      {paying && <PayDialog row={paying} busy={busy} post={post} close={() => pay(null)} error={error} />}
      {undoing && <UnpaidDialog row={undoing} run={run} busy={busy} close={() => undo(null)} error={error}/>}
      <div className="sheet-foot">
        {exports}
        {(open || (admin && last)) && (
          <button
            className="btn ghost"
            disabled={busy || hasDraft}
            onClick={async () => {
              if (
                confirm(
                  open ? 'إغلاق ' + periodName + ' وتجهيز الكشف التالي؟' : 'إعادة فتح ' + periodName + '؟'
                ) &&
                (await run(() =>
                  api(base + '/period/' + p.id + '/status', { body: { status: open ? 'closed' : 'open' } })
                ))
              )
                allow(false);
            }}
          >
            {(open ? 'إنهاء ' : 'إعادة فتح ') + periodName}
          </button>
        )}
      </div>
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
  undo,
  familyActions,
  draft,
  update,
}: Pick<Props, 'services' | 'busy' | 'manager' | 'run' | 'post' | 'familyActions'> & {
  r: Charge;
  p: Period;
  editable: boolean;
  pay: () => void;
  undo: () => void;
  draft?: ReadingDraft;
  update: (readings: Reading[] | null) => void;
}) {
  const [more, toggle] = useState(false);
  const [hint, setHint] = useState('');
  const external = p.department === 'water_external';
  const readings = draft?.readings ?? readingsOf(r);
  const source = draft?.source ?? r;
  const dirty = !!draft;
  const multiple = external && (readings.length > 1 || (source.fills?.length ?? 0) > 1);
  const reset = () => update(null);
  useEffect(() => setHint(''), [r.paid, r.remaining, draft]);
  const measured = readings.map(measure);
  const valid = measured.every(x => x.valid);
  const rate = BigInt(Math.round(Number(p.rate)*100));
  const ticks = valid ? measured.reduce((sum,x)=>sum+BigInt(x.ticks),0n) : 0n;
  const total = ticks * rate;
  const amount = dirty && valid ? Number((total + 99999n) / 100000n) : Number(r.amount);
  const change = (index: number, patch: Partial<Reading>) =>
    update(readings.map((x,i)=>i === index ? {...x,...patch} : x));
  const addReading = () => update([...readings,{previous:'',current:''}]);
  const due = Number(r.remaining),
    past = Number(r.previous_remaining),
    paid = settled(r);
  const canPay = editable && !dirty && due > 0;
  const partial = !paid && Number(r.paid) > 0;
  const choosePaid = () => {
    if (!canPay) {
      setHint(paid ? 'الدفعة مسجّلة' : missing(r) ? 'أدخل القراءة أولًا' : 'لا يوجد مبلغ مستحق');
      return;
    }
    if (past || due > 1e7) return pay();
    void post(path(r) + '/payment', {
      allocation: 'full', amount: due, expected_remaining: r.remaining,
      expected_previous: r.previous_remaining,
    }, 'تم تسجيل الدفعة');
  };
  const save = async (note: string) => {
    if (!services && !valid) return;
    const ok = await run(() =>
      api(path(r), {
        method: 'PATCH',
        body: {
          current_reading: services ? null : Number(readings[0].current),
          ...(external ? {
            previous_reading: Number(readings[0].previous),
            expected_fills: source.fill_version,
            extra_readings: readings.slice(1).map(x => ({
              previous_reading:Number(x.previous),current_reading:Number(x.current),
            })),
          } : {}),
          expected_previous: source.previous_reading,
          expected_rate: draft?.rate ?? p.rate,
          note,
          expected_reading: source.current_reading,
          expected_note: source.note,
        },
      })
    );
    if (ok) reset();
  };
  const paymentCell = (
    <td className="row-payment">
      <div className="payment-choice" role="group" aria-label={'الدفع لعائلة ' + r.family_name}>
        <button type="button" className={'pay-button' + (paid ? ' done' : '')}
          aria-pressed={paid} disabled={!editable || dirty || busy} onClick={choosePaid}>
          {paid && <Check size={14} aria-hidden />}دفع
        </button>
        <button type="button" className="unpaid-button"
          aria-pressed={!paid && !partial && (due > 0 || missing(r))}
          disabled={!editable || dirty || busy}
          onClick={() => Number(r.paid) > 0 ? undo() : setHint('لا توجد دفعة مسجّلة')}>
          لم يدفع
        </button>
      </div>
      {partial && <small className="part-paid">دفع جزئي · {money(Number(r.paid))}</small>}
      {!paid && !due && !missing(r) && <small>لا مستحق</small>}
      {hint && <small className="muted" aria-live="polite">{hint}</small>}
      {canPay && (paid || missing(r)) && (
        <button className="text-action pay-link" disabled={busy} onClick={pay}>
          سداد الدين
        </button>
      )}
    </td>
  );
  const name = (
    <>
      <button className="text-action family-toggle" aria-expanded={more} onClick={() => toggle(!more)}>
        {r.family_name}
        <ChevronDown size={14} aria-hidden />
      </button>
      {past > 0 && <small className="exp">دين سابق {money(past)}</small>}
      {Number(r.adjustment) !== 0 && <small>تسوية {money(Number(r.adjustment))}</small>}
      {Number(r.paid) > 0 && due > past && <small>متبقٍ {money(due)}</small>}
    </>
  );
  return (
    <tbody className={'family-entry' + (multiple ? ' multi-fill' : '')}>
      {measured.map(({previous,current,ticks:usage,valid:complete}, index) => {
        const label = index ? ' للتعبئة ' + (index+1) : '';
        const problem = !previous ? 'أدخل السابقة' : !current ? 'أدخل الحالية' :
          usage < 0 ? 'أقل من السابقة' : 'تحقق من القراءة';
        return (
          <tr className="entry-main" key={index}>
            <th scope="row" className="family-name">
              {index === 0 && name}
              {multiple && <small className="fill-number">التعبئة {index+1}</small>}
            </th>
            {!services && (
              <>
                <td className="prior-reading">
                  {external && editable ? (
                    <input type="number" className="input" lang="en" inputMode="decimal"
                      aria-label={'القراءة السابقة' + label}
                      min="0" max="10000000000" step=".001" required placeholder="السابقة" disabled={busy}
                      value={previous} onChange={e => change(index,{previous:e.target.value})}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.currentTarget.closest('tr')?.querySelector<HTMLInputElement>('.new-reading input')?.focus();
                        }
                      }} />
                  ) : previous || '—'}
                </td>
                <td className="new-reading">
                  {editable ? (
                    <form onSubmit={e => {
                      e.preventDefault();
                      if (valid && dirty && !busy) void save(r.note);
                    }}>
                      <input type="number" lang="en" inputMode="decimal" aria-label={'القراءة الحالية' + label}
                        className="input" min={Number(previous)} step=".001" max="10000000000" value={current}
                        required placeholder="أدخل" disabled={busy}
                        onChange={e => change(index,{current:e.target.value})} />
                      {dirty && !multiple && (
                        <div className="reading-save">
                          <button className="text-action" disabled={!valid || busy}>حفظ</button>
                          <button type="button" className="text-action" disabled={busy}
                            aria-label="تراجع عن القراءة" onClick={reset}><X size={15} /></button>
                        </div>
                      )}
                    </form>
                  ) : current || '—'}
                  {dirty && !complete && (current || previous) && <small className="exp">{problem}</small>}
                </td>
                <td className="used-units">{complete ? usage / 1000 : '—'}</td>
                <td className="row-rate" data-unit={unitName[p.unit]}>{money(Number(p.rate))}</td>
              </>
            )}
            <td className="row-amount">
              <bdi>{!services && !complete ? '—' : multiple ? fillAmount(BigInt(usage)*rate) : money(amount)}</bdi>
            </td>
            {multiple ? (
              <td className="row-payment">
                {editable && measured.length > 1 && (
                  <button className="text-action fill-remove" type="button" disabled={busy}
                    aria-label={'إزالة التعبئة ' + (index+1)}
                    onClick={() => update(readings.filter((_,i)=>i !== index))}>
                    <X size={14} aria-hidden /> إزالة
                  </button>
                )}
              </td>
            ) : paymentCell}
          </tr>
        );
      })}
      {multiple && (
        <tr className="entry-main fill-total">
          <th scope="row" className="family-name">مجموع الأسبوع</th>
          <td className="fill-count" colSpan={2}>عدد التعبئات {readings.length}</td>
          <td className="used-units">{valid ? Number(ticks)/1000 : '—'}</td>
          <td className="row-rate" data-unit={unitName[p.unit]}>{money(Number(p.rate))}</td>
          <td className="row-amount">
            <bdi>{valid ? money(amount) : '—'}</bdi>
            {valid && total % 100000n !== 0n && <small>قبل التقريب <bdi>{fillAmount(total)}</bdi></small>}
          </td>
          {paymentCell}
        </tr>
      )}
      {external && editable && (
        <tr className="fill-footer">
          <td colSpan={7}>
            <div className="actions">
              <button className="btn sm ghost fill-add" type="button" disabled={busy} onClick={addReading}>
                <Plus size={16} aria-hidden /> إضافة تعبئة
              </button>
              {multiple && dirty && (
                <>
                  <button className="btn sm gold" disabled={busy || !valid} onClick={() => void save(r.note)}>حفظ التعبئات</button>
                  <button className="text-action" disabled={busy} onClick={reset}>تراجع</button>
                </>
              )}
            </div>
          </td>
        </tr>
      )}
      {more && (
        <tr>
          <td colSpan={services ? 3 : 7} className="entry-extra">
            {familyActions(r.family_id)}
            <div className="period-context">
              <span>السابق {money(Number(r.previous_due))}</span>
              <span>المدفوع {money(Number(r.paid))}</span>
              <span>المتبقي من هذا الكشف {money(Number(r.current_remaining))}</span>
              <strong>المتبقي {money(due)}</strong>
            </div>
            {canPay && (
              <button className="btn sm ghost" disabled={busy} onClick={pay}>
                تسجيل مبلغ آخر
              </button>
            )}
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
                    حفظ التغييرات
                  </button>
                </form>
                {manager && (
                  <details>
                    <summary>تعديل المبلغ</summary>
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
                            'تم تعديل المبلغ'
                          )
                        )
                          form.reset();
                      }}
                    >
                      <label>
                        نوع التعديل
                        <select className="input" name="sign">
                          <option value="-1">تخفيض أو دعم</option>
                          <option value="1">زيادة المستحق</option>
                        </select>
                      </label>
                      <label>
                        مبلغ التعديل
                        <input
                          className="input"
                          name="value"
                          type="number"
                          lang="en"
                          required
                          step=".01"
                          min=".01"
                          max="10000000"
                        />
                      </label>
                      <label>
                        سبب التعديل
                        <input className="input" name="reason" required minLength={3} maxLength={200} />
                      </label>
                      <button className="btn sm ghost" disabled={busy || dirty}>
                        حفظ التعديل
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

function UnpaidDialog({ row, busy, run, close, error }: Pick<Props,'busy'|'run'|'error'> & {
  row: Charge; close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [attempted, attempt] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const submit = async () => {
    attempt(true);
    if (await run(() => api(path(row) + '/unpaid', {
      body: { confirm: true, last_payment_id: row.last_payment_id, expected_paid: row.paid },
    }), 'تم إلغاء دفعات هذا الكشف')) close();
  };
  return (
    <dialog className="pay-dialog family-dialog" ref={ref} aria-labelledby="unpaid-title"
      onCancel={e => {e.preventDefault(); if (!busy) close();}}>
      <h3 id="unpaid-title">تغيير الحالة إلى «لم يدفع»؟</h3>
      <p>{row.family_name}</p>
      <p>سيتم إلغاء دفعات العائلة في هذا الكشف فقط، ومجموعها <strong>{money(Number(row.paid))}</strong>.</p>
      {attempted && error && <p className="alert err" role="alert">{error}</p>}
      <div className="actions">
        <button className="btn ghost" type="button" disabled={busy} onClick={close}>تراجع</button>
        <button className="btn confirm-remove" type="button" disabled={busy} onClick={submit}>تأكيد الإلغاء</button>
      </div>
    </dialog>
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
  const [entered, setEntered] = useState('');
  const payment = Number(entered);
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
          تسجيل دفعة · {r.family_name}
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
          <span>المتبقي من هذا الكشف</span>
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
              void pay('oldest', payment);
            }}
          >
            <label>
              المبلغ المستلم
              <input
                className="input"
                name="amount"
                type="number"
                value={entered}
                onChange={event => setEntered(event.target.value)}
                lang="en"
                inputMode="decimal"
                step=".01"
                min=".01"
                max={Math.min(1e7, due)}
                required
              />
            </label>
            {payment > 0 && payment <= Math.min(1e7, due) && !Number.isInteger(payment) && (
              <small role="status">سيظهر في الكشف {money(Math.ceil(payment))}، والمتبقي {money(due - Math.ceil(payment))}.</small>
            )}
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
