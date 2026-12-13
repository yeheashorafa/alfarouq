'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import PublicMovements from './PublicMovements';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDownLeft, ArrowUpRight, Receipt, TrendingUp, Wallet } from 'lucide-react';
import type { Summary } from '@/lib/types';
import { fmtDate, fmtDateTime, money, monthName } from '@/lib/format';

const PAL = ['var(--n9)', 'var(--sky)', 'var(--gold)', 'var(--inc)', 'var(--warning)', 'var(--exp)'];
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
  const series = useMemo(() => d.monthly.map((m) => ({ ...m, label: `${monthName(m.month)} ${m.month.slice(0,4)}` })), [d.monthly]);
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
                    <Bar name="مدخولات" dataKey="income" fill="var(--inc)" radius={[6, 6, 0, 0]} />
                    <Bar name="مخرجات" dataKey="expense" fill="var(--exp)" radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="legend"><span><i style={{ background: 'var(--inc)' }} />مدخولات</span><span><i style={{ background: 'var(--exp)' }} />مخرجات</span></div>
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

          {showBalance && <section className="row r3">
            {d.payers.map((p) => {
              return (
                <div className="card payer" key={p.id}>
                  <div className="ph">
                    <div className="av">{p.name.trim().split(' ').pop()?.[0]}</div>
                    <div><h4>{p.name}</h4><span className="tag">{p.duty}</span></div>
                  </div>
                  <div className="st"><span>المستلم</span><b className="inc">{money(p.received)}</b></div>
                  <div className="st"><span>{/^أبو [آأا]دم الحلاق$/.test(p.name.trim()) ? 'المصروف لصيانة الخدمات' : 'المصروف'}</span><b className="exp">{money(p.spent)}</b></div>
                  {p.account_code === 'karim_review' && <Link className="back-link review-link" href="/admin/transactions?review=1">مراجعة الحركات ({p.entries})</Link>}
                </div>
              );
            })}
          </section>}

          <section className={showBalance ? "row r21" : "row"}>
            <div className="card">
              <h3>نمو الرصيد</h3>
              <div className="chart">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={series}>
                    
                    <CartesianGrid vertical={false} />
                    <XAxis dataKey="label" reversed tickLine={false} axisLine={false} />
                    <YAxis orientation="right" tickLine={false} axisLine={false} width={48} />
                    <Tooltip contentStyle={tip} formatter={(v) => money(Number(v))} />
                    <Area name="الرصيد" type="monotone" dataKey="balance" stroke="var(--n9)" strokeWidth={3} fill="var(--sky)" fillOpacity={0.12} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
            {showBalance && <div className="card">
              <h3>سجل التعديلات</h3>
              <ul className="log" tabIndex={0} aria-label="سجل التعديلات">
                {d.audit.map((a) => (
                  <li key={a.id}><div>{a.details}<span>{fmtDateTime(a.at)}{a.author ? ` · ${a.author}` : ''}</span></div></li>
                ))}
              </ul>
            </div>}
          </section>

          {!showBalance && <PublicMovements rows={d.movements ?? []} />}
          {showBalance && <section className="card" style={{ marginTop: 14 }}>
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
          </section>}
        </>
      )}
    </>
  );
}
