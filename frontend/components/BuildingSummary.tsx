import { useState } from 'react';
import { api } from '@/lib/api';
import { money, fmtDate, fmtDateTime, today } from '@/lib/format';
import { base, type Transfer, type Run, type Funds } from '@/lib/operations';

export function Totals({ items }: { items: [string, number][] }) {
  return (
    <div className="totals">
      {items.map(([label, n]) => (
        <div key={label}>
          <span>{label}</span>
          <bdi>{money(n)}</bdi>
        </div>
      ))}
    </div>
  );
}
export function CashTotals({ funds }: { funds: Funds }) {
  return (
    <Totals
      items={[
        ['إجمالي التحصيل', funds.collected],
        ['قيد التسليم', funds.pending],
        ['تم استلامه', funds.accepted],
        ['متاح للتسليم', funds.available],
      ]}
    />
  );
}
const state = { pending: 'بانتظار الاستلام', accepted: 'تم الاستلام', rejected: 'مرفوض' };
export function Handover({ t, manager, busy, run }: { t: Transfer; manager: boolean; busy: boolean; run: Run }) {
  const [date, setDate] = useState(today),
    [note, setNote] = useState('');
  function decide(status: 'accepted' | 'rejected') {
    if (
      !date ||
      !confirm(
        (status === 'accepted' ? 'اعتماد مدخول للصندوق بمبلغ ' : 'رفض طلب التسليم بمبلغ ') +
          money(Number(t.amount)) +
          '؟'
      )
    )
      return;
    void run(
      () => api(base + '/transfer/' + t.id + '/decision', { body: { status, date, note } }),
      status === 'accepted' ? 'تم الاستلام وتسجيل المدخول' : 'تم رفض الطلب وإتاحة المبلغ للتسليم'
    );
  }
  return (
    <article className="handover">
      <div className="head">
        <strong>
          #{t.id} · <bdi>{money(Number(t.amount))}</bdi>
        </strong>
        <span className={'status ' + t.status}>{state[t.status]}</span>
      </div>
      <small className="muted">
        {t.sender} · {fmtDateTime(t.created_at)}
      </small>
      {t.decision_date && (
        <p>
          {t.receiver} · {fmtDate(t.decision_date)} {t.transaction_id && ' · حركة #' + t.transaction_id}
        </p>
      )}
      {t.note && <p>{t.note}</p>}
      {manager && t.status === 'pending' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            decide('accepted');
          }}
        >
          <div className="fgrid">
            <label>
              تاريخ القرار
              <input
                className="input"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <label>
              ملاحظة التسليم
              <input className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
          </div>
          <div className="actions">
            <button className="btn gold" disabled={busy}>
              تأكيد الاستلام
            </button>
            <button
              type="button"
              className="btn ghost"
              disabled={busy || !date}
              onClick={() => decide('rejected')}
            >
              رفض الطلب
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
