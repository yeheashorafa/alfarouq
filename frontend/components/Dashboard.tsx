'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import PublicMovements from './PublicMovements';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDownLeft, ArrowUpRight, Receipt, TrendingUp, Wallet } from 'lucide-react';
import type { Summary } from '@/lib/types';
import { fmtDateTime, money, monthName } from '@/lib/format';

const PAL = ['var(--n9)', 'var(--sky)', 'var(--gold)', 'var(--inc)', 'var(--warning)', 'var(--exp)'];
const tip = { background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 12, direction: 'rtl' as const };

function Kpi({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone: string }) {
  return (
    <div className="card kpi">
      <div className={`ico ${tone}`}>{icon}</div>
      <div><small>{label}</small><b><bdi>{value}</bdi></b>{sub && <em>{sub}</em>}</div>
    </div>
  );
}

function FundCards({label, fund}:{label:string; fund:{income:number;expense:number;net?:number}}) {
  // Also work during a rolling upgrade when the API only returns the two totals.
  const net = fund.net ?? (Math.round(fund.income*100)-Math.round(fund.expense*100))/100;
  return <>
    <Kpi tone="inc" icon={<ArrowDownLeft />} label={'مدخول '+label} value={money(fund.income)} />
    <Kpi tone="exp" icon={<ArrowUpRight />} label={'مصروف '+label} value={money(fund.expense)} />
    <Kpi tone={net<0?'exp':net>0?'inc':'sky'} icon={<Wallet />} label={'صافي '+label} value={money(net)} />
  </>;
}

function Activity({ title, entries }: {title:string; entries:Summary['audit']}) {
  return <section className="card activity">
    <h3>{title}</h3>
    {!entries.length ? <p className="muted">لا توجد تعديلات مسجلة بعد.</p> :
      <ul className="log" tabIndex={0} aria-label={title}>
        {entries.map(a => <li key={a.id}><div>{a.details}<span>{fmtDateTime(a.at)}{a.author && ' · '+a.author}</span></div></li>)}
      </ul>}
  </section>;
}

export default function Dashboard({ d, showBalance = false }: { d: Summary; showBalance?: boolean }) {
  const series = useMemo(() => d.monthly.map((m) => ({ ...m, label: `${monthName(m.month)} ${m.month.slice(0,4)}` })), [d.monthly]);
  const cur = d.monthly[d.monthly.length - 1];
  const catTotal = d.categories.reduce((s, c) => s + c.value, 0);
  // Compatible with an older private API during a rolling deployment.
  const rows = d.movements ?? d.recent.filter(t => t.status === 'active').map(t => ({
    type: t.type, date: t.date, amount: t.amount, category: t.category, source: '—',
    payer: t.payer_name, note: t.note || undefined
  }));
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

      {d.buckets && <>
        <section className="fund-split" aria-label="تفاصيل المياه والخدمات">
          <FundCards label="المياه" fund={d.buckets.water}/>
          <FundCards label="الخدمات" fund={d.buckets.services}/>
        </section>
        {(d.buckets.other.income>0 || d.buckets.other.expense>0) && (
          <div className="card legacy-total">
            <strong>غير مصنّف ضمن الإجمالي</strong>
            <span>مدخول <bdi>{money(d.buckets.other.income)}</bdi></span>
            <span>مصروف <bdi>{money(d.buckets.other.expense)}</bdi></span>
            {showBalance && d.auditGroups && <Link className="back-link" href="/admin/transactions?uncategorized=1">تصنيف البنود</Link>}
          </div>
        )}
      </>}
      <PublicMovements rows={rows} />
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
            {d.payers.filter(p => p.account_code !== 'karim_review' || Number(p.entries) > 0).map((p) => {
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

          <section className="row">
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
          </section>

        </>
      )}
      {showBalance && <div className="audit-cards">
        <Activity title="سجل التعديلات" entries={d.audit} />
        {d.auditGroups && <>
          <Activity title="سجل تعديلات أبو العز شحادة (مياه داخلي)" entries={d.auditGroups.water_internal} />
          <Activity title="سجل تعديلات أبو آدم الحلاق (مياه خارجي)" entries={d.auditGroups.water_external} />
          <Activity title="سجل تعديلات أبو مصعب صبح (خدمات)" entries={d.auditGroups.services} />
          <Activity title="سجل تعديلات أبو كريم الشرفا (مياه وخدمات)" entries={d.auditGroups.finance} />
        </>}
      </div>}
    </>
  );
}
