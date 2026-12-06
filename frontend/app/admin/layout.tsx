'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowLeftRight, LayoutDashboard, LogOut, Settings, Users } from 'lucide-react';
import { AuthCtx } from '@/components/auth';
import { api } from '@/lib/api';
import type { User } from '@/lib/types';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const isLogin = path === '/admin/login';

  useEffect(() => {
    if (isLogin) { setReady(true); return; }
    api<{ user: User }>('/api/auth/me').then((r) => { setUser(r.user); setReady(true); }).catch(() => router.replace('/admin/login'));
  }, [isLogin, router]);

  if (isLogin) return <>{children}</>;
  if (!ready || !user) return <div className="center"><div className="spinner" /></div>;

  const nav = [
    { href: '/admin', label: 'نظرة عامة', icon: LayoutDashboard },
    { href: '/admin/transactions', label: 'الحركات', icon: ArrowLeftRight },
    ...(user.role === 'admin' ? [{ href: '/admin/users', label: 'المستخدمون', icon: Users }] : []),
    { href: '/admin/settings', label: 'الإعدادات', icon: Settings },
  ];
  const logout = async () => { await api('/api/auth/logout', { method: 'POST', body: {} }); router.replace('/admin/login'); };

  return (
    <AuthCtx.Provider value={{ user }}>
      <div className="shell">
        <aside className="side">
          <div className="brand"><img src="/logo.jpg" alt="" /><div><b>عمارة الفاروق</b><small>القسم المالي</small></div></div>
          <nav className="nav">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} className={path === n.href ? 'on' : ''}><n.icon size={19} />{n.label}</Link>
            ))}
          </nav>
          <div className="me"><div><b>{user.name}</b><small>{user.role === 'admin' ? 'مدير' : 'محرر'}</small></div>
            <button onClick={logout} aria-label="تسجيل الخروج"><LogOut size={18} /></button></div>
        </aside>
        <main className="main">{children}</main>
        <nav className="bottom">
          {nav.map((n) => (
            <Link key={n.href} href={n.href} className={path === n.href ? 'on' : ''}><n.icon size={21} /><span>{n.label}</span></Link>
          ))}
          <button onClick={logout}><LogOut size={21} /><span>خروج</span></button>
        </nav>
      </div>
    </AuthCtx.Provider>
  );
}
