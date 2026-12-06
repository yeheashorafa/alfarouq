'use client';
import { useMemo, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDownLeft, ArrowUpRight, Receipt, TrendingUp, Wallet } from 'lucide-react';
import type { Summary } from '@/lib/types';
import { fmtDate, fmtDateTime, money, monthName } from '@/lib/format';

const PAL = ['#17336b', '#4f9fd8', '#c9a24b', '#8fb3e3', '#e8d29a', '#5f7fb8'];
const tip = { background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 12, direction: 'rtl' as const };

function Kpi({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone: string }) {
  return (
    <div className="card kpi">
      <div className={`ico ${tone}`}>{icon}</div>
      <div><small>{label}</small><b>{value}</b>{sub && <em>{sub}</em>}</div>
    </div>
  );
}

export default function Dashboard({ d, showBalance = false }: { d: Summary; showBalance?: boolean }) {
  const [f, setF] = useState<'all' | 'income' | 'expense'>('all');
  const series = useMemo(() => d.monthly.map((m) => ({ ...m, label: monthName(m.month) })), [d.monthly]);
  const cur = d.monthly[d.monthly.length - 1];
  const catTotal = d.categories.reduce((s, c) => s + c.value, 0);
  const rows = d.recent.filter((t) => f === 'all' || t.type === f);
  const empty = d.monthly.length === 0;

  return (
    <>
      <section className="kpis pull">
        {showBalance && <Kpi tone="gold" icon={<Wallet size={22} />} label="الرصيد الحالي" value={money(d.balance)} sub="بعد كل المصروفات" />}
        <Kpi tone="inc" icon={<ArrowDownLeft size={22} />} label="إجمالي المدخولات" value={money(d.income)} sub="منذ بداية التسجيل" />
        <Kpi tone="exp" icon={<ArrowUpRight size={22} />} label="إجمالي المخرجات" value={money(d.expense)} sub="منذ بداية التسجيل" />
        <Kpi tone="sky" icon={<TrendingUp size={22} />} label={cur ? `صافي ${monthName(cur.month)}` : 'صافي الشهر'} value={money(cur ? cur.income - cur.expense : 0)} sub="مدخولات − مخرجات" />
        <Kpi tone="navy" icon={<Receipt size={22} />} label="عدد الحركات" value={String(d.count)} sub="الحركات الفعّالة" />
      </section>

      {empty ? (
        <div className="card empty">لا توجد حركات مسجلة بعد. ستظهر هنا الأرقام والرسوم فور إضافة أول حركة.</div>
      ) : (
        <>
          <section className="row r21">
            <div className="card">
              <h3>المدخولات والمخرجات شهريًا</h3>
              <div className="chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={series} barGap={4}>
                    <CartesianGrid vertical={false} />
                    <XAxis dataKey="label" reversed tickLine={false} axisLine={false} />
                    <YAxis orientation="right" tickLine={false} axisLine={false} width={48} />
                    <Tooltip contentStyle={tip} formatter={(v) => money(Number(v))} cursor={{ fill: 'rgba(79,159,216,.08)' }} />
                    <Bar name="مدخولات" dataKey="income" fill="#4f9fd8" radius={[6, 6, 0, 0]} />
                    <Bar name="مخرجات" dataKey="expense" fill="#c9a24b" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="legend"><span><i style={{ background: '#4f9fd8' }} />مدخولات</span><span><i style={{ background: '#c9a24b' }} />مخرجات</span></div>
            </div>
            <div className="card">
              <h3>توزيع المصروفات</h3>
              {d.categories.length === 0 ? <p className="muted">لا توجد مصروفات بعد.</p> : (
                <>
                  <div className="chart small">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={d.categories} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="92%" paddingAngle={2} stroke="none">
                          {d.categories.map((_, i) => <Cell key={i} fill={PAL[i % PAL.length]} />)}
                        </Pie>
                        <Tooltip contentStyle={tip} formatter={(v) => money(Number(v))} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <ul className="cats">
                    {d.categories.map((c, i) => (
                      <li key={c.name}><i style={{ background: PAL[i % PAL.length] }} /><span>{c.name}</span><b>{Math.round((c.value / catTotal) * 100)}%</b></li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </section>

          <section className="row r3">
            {d.payers.map((p) => {
              const pct = p.received > 0 ? Math.min(100, Math.round((p.spent / p.received) * 100)) : 0;
              return (
                <div className="card payer" key={p.id}>
                  <div className="ph">
                    <div className="av">{p.name.trim().split(' ').pop()?.[0]}</div>
                    <div><h4>{p.name}</h4><span className="tag">{p.duty}</span></div>
                  </div>
                  <div className="st"><span>المستلم</span><b className="inc">{money(p.received)}</b></div>
                  <div className="st"><span>المصروف</span><b className="exp">{money(p.spent)}</b></div>
                  <div className="st"><span>المتبقي بعهدته</span><b>{money(p.received - p.spent)}</b></div>
                  <div className="bar"><i style={{ width: `${pct}%` }} /></div>
                  <div className="cap">صُرف {pct}% مما استلمه</div>
                </div>
              );
            })}
          </section>

          <section className="row r21">
            <div className="card">
              <h3>نمو الرصيد</h3>
              <div className="chart">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={series}>
                    <defs>
                      <linearGradient id="gb" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#c9a24b" stopOpacity={0.45} />
                        <stop offset="95%" stopColor="#c9a24b" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid vertical={false} />
                    <XAxis dataKey="label" reversed tickLine={false} axisLine={false} />
                    <YAxis orientation="right" tickLine={false} axisLine={false} width={48} />
                    <Tooltip contentStyle={tip} formatter={(v) => money(Number(v))} />
                    <Area name="الرصيد" type="monotone" dataKey="balance" stroke="#c9a24b" strokeWidth={3} fill="url(#gb)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
            <div className="card">
              <h3>سجل التعديلات</h3>
              <ul className="log">
                {d.audit.map((a) => (
                  <li key={a.id}><div>{a.details}<span>{fmtDateTime(a.at)}{a.author ? ` · ${a.author}` : ''}</span></div></li>
                ))}
              </ul>
            </div>
          </section>

          <section className="card" style={{ marginTop: 14 }}>
            <div className="head">
              <h3>آخر الحركات</h3>
              <div className="seg sm">
                {([['all', 'الكل'], ['income', 'مدخولات'], ['expense', 'مصروفات']] as const).map(([k, l]) => (
                  <button key={k} className={f === k ? 'on' : ''} onClick={() => setF(k)}>{l}</button>
                ))}
              </div>
            </div>
            <table className="tbl">
              <thead><tr><th>التاريخ</th><th>النوع</th><th>البيان</th><th>المسؤول</th><th>المبلغ</th></tr></thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} className={t.status === 'cancelled' ? 'x' : ''}>
                    <td data-label="التاريخ">{fmtDate(t.date)}</td>
                    <td data-label="النوع"><span className={`chip ${t.type === 'income' ? 'i' : 'e'}`}>{t.type === 'income' ? 'مدخول' : 'مصروف'}</span></td>
                    <td data-label="البيان">{t.note || t.category}{t.status === 'cancelled' && <small className="muted"> — ملغاة: {t.cancel_reason}</small>}</td>
                    <td data-label="المسؤول">{t.payer_name}</td>
                    <td data-label="المبلغ"><b className={t.type === 'income' ? 'inc' : 'exp'}>{t.type === 'income' ? '+' : '−'}{money(t.amount)}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </>
  );
}
