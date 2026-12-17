'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import {isDepartment} from '@/lib/building';
import type {User} from '@/lib/types';

const dashboard = (user: User) => isDepartment(user.role) ? '/admin/building/' + user.role : '/admin';

export default function Login() {
  const router = useRouter();
  const [u, setU] = useState('');
  const [p, setP] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(false);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;
    api<{user: User}>('/api/auth/me')
      .then(({ user }) => { if (active) router.replace(dashboard(user)); })
      .catch(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [router]);

  if (checking) return <div className="center" role="status">جارٍ التحقق من تسجيل الدخول…</div>;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const {user} = await api<{user:User}>('/api/auth/login', { body: { username: u, password: p, remember } });
      router.replace(dashboard(user));
    }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };

  return (
    <div className="login">
      <div className="lbrand">
        <img src="/logo.jpg" alt="شعار عمارة الفاروق" />
        <h1>عمارة الفاروق</h1>
        <p>نظام إدارة العمارة</p>
      </div>
      <div className="lform">
        <form onSubmit={submit} className="card lcard">
          <h2>تسجيل الدخول</h2>
          <label>اسم المستخدم<input className="input" value={u} onChange={(e) => setU(e.target.value)} autoComplete="username" autoCapitalize="none" required /></label>
          <label>كلمة المرور<input className="input" type="password" value={p} onChange={(e) => setP(e.target.value)} autoComplete="current-password" required /></label>
          <label className="remember-login">
            <input type="checkbox" name="remember" checked={remember} disabled={busy}
              onChange={e => setRemember(e.target.checked)} />
            تذكّرني على هذا الجهاز لمدة 30 يومًا
          </label>
          {err && <div className="alert err" role="alert">{err}</div>}
          <button className="btn gold" disabled={busy}>{busy ? 'جارٍ الدخول…' : 'دخول'}</button>
        </form>
      </div>
    </div>
  );
}
