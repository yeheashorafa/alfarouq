'use client';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/components/auth';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

import { roleLabels } from '@/lib/building';
import type { Role } from '@/lib/types';

type U = { id: number; username: string; name: string; role: Role; active: number; can_delete: boolean; created_at: string };

export default function UsersPage() {
  const { user } = useAuth();
  const router = useRouter();
  const [users, setUsers] = useState<U[]>([]);
  const [f, setF] = useState({ username: '', name: '', password: '', role: 'editor' });
  const [reset, setReset] = useState<{ id: number; pw: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; m: string } | null>(null);

  const load = useCallback(() => api<{ users: U[] }>('/api/admin/users').then((r) => setUsers(r.users)), []);
  useEffect(() => { if (user && user.role !== 'admin') router.replace('/admin'); else load().catch(() => {}); }, [user, router, load]);
  const flash = (ok: boolean, m: string) => { setMsg({ ok, m }); setTimeout(() => setMsg(null), 3500); };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api('/api/admin/users', { body: f }); setF({ username: '', name: '', password: '', role: 'editor' }); flash(true, 'تمت إضافة المستخدم'); load(); }
    catch (x) { flash(false, (x as Error).message); }
  };
  const patch = async (id: number, body: object, ok: string) => {
    try { await api(`/api/admin/users/${id}`, { method: 'PATCH', body }); setReset(null); flash(true, ok); load(); }
    catch (x) { flash(false, (x as Error).message); }
  };

  const [removing, setRemoving] = useState<number | null>(null);
  async function remove(u: U) {
    if (removing !== null || !u.can_delete || u.active || u.id === user?.id) return;
    if (!confirm('هل أنت متأكد من حذف حساب ' + u.name + ' (' + u.username + ')؟\nلا يمكن التراجع عن الحذف. سيتاح اسم الدخول لحساب جديد.')) return;
    setRemoving(u.id);
    try {
      await api('/api/admin/users/' + u.id, { method: 'DELETE', body: { confirm: true, username: u.username } });
      setUsers(list => list.filter(item => item.id !== u.id));
      flash(true, 'حُذف حساب ' + u.name);
    } catch (e) {
      flash(false, (e as Error).message);
      void load().catch(() => {});
    } finally {
      setRemoving(null);
    }
  }

  return (
    <>
      <div className="head top"><h2>المستخدمون</h2></div>
      {msg && <div className={`alert ${msg.ok ? 'ok' : 'err'}`}>{msg.m}</div>}
      <form className="card form" onSubmit={create}>
        <h3>إضافة مستخدم</h3>
        <div className="fgrid">
          <label>الاسم<input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></label>
          <label>اسم المستخدم (إنجليزي)<input className="input" dir="ltr" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoCapitalize="none" required /></label>
          <label>كلمة المرور (8 أحرف+)<input className="input" dir="ltr" type="password" minLength={8} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></label>
          <label>الصلاحية<select aria-label="الصلاحية" className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{Object.entries(roleLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
        </div>
        <button className="btn gold">إضافة</button>
      </form>
      <section className="card" style={{ marginTop: 14 }}>
        <h3>الحسابات</h3>
        <table className="tbl">
          <thead><tr><th>الاسم</th><th>المستخدم</th><th>الصلاحية</th><th>الحالة</th><th /></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={u.active ? '' : 'x'}>
                <td data-label="الاسم">{u.name}<small className="muted"> · {fmtDateTime(u.created_at)}</small></td>
                <td data-label="المستخدم" dir="ltr">{u.username}</td>
                <td data-label="الصلاحية">{u.id === user?.id ? roleLabels[u.role] : <select aria-label={'صلاحية '+u.name} className="input" value={u.role} onChange={e=>{if(confirm('تغيير صلاحية المستخدم؟')) void patch(u.id,{role:e.target.value},'تم تغيير الصلاحية');}}>{Object.entries(roleLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select>}</td>
                <td data-label="الحالة">{u.active ? 'فعّال' : 'معطّل'}</td>
                <td data-label="">
                  {reset?.id === u.id ? (
                    <span className="inl">
                      <input className="input" dir="ltr" type="password" placeholder="كلمة مرور جديدة" value={reset.pw} onChange={(e) => setReset({ id: u.id, pw: e.target.value })} />
                      <button className="btn sm gold" onClick={() => patch(u.id, { password: reset.pw }, 'تم تغيير كلمة المرور')}>حفظ</button>
                    </span>
                  ) : (
                    <span className="inl">
                      <button className="btn sm ghost" onClick={() => setReset({ id: u.id, pw: '' })}>كلمة مرور</button>
                      {u.id !== user?.id && <button disabled={removing === u.id} className="btn sm ghost" onClick={() => patch(u.id, { active: !u.active }, u.active ? 'تم التعطيل' : 'تم التفعيل')}>{u.active ? 'تعطيل' : 'تفعيل'}</button>}
                      {!u.active && !u.can_delete && <small className="muted">له بيانات مسجّلة، يمكن تعطيله فقط</small>}
                      {u.can_delete && !u.active && u.id !== user?.id && (
                        <button className="btn sm danger" disabled={removing !== null} onClick={() => void remove(u)}>
                          {removing === u.id ? 'جارٍ الحذف…' : 'حذف الحساب'}
                        </button>
                      )}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
