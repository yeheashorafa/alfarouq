'use client';
import { useEffect, useState } from 'react';
import ThemeButton from '@/components/ThemeButton';
import { Newspaper, BookOpen } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ArrowLeftRight, LayoutDashboard, LogOut, Settings, Users, Droplets, Building2, KeyRound } from 'lucide-react';
import { AuthCtx } from '@/components/auth';
import { api } from '@/lib/api';
import { isDepartment, roleLabels } from '@/lib/building';
import type { User } from '@/lib/types';

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const isLogin = path === '/admin/login';

  useEffect(() => {
    if (isLogin) { setUser(null); setReady(false); return; }
    let active=true;
    api<{ user: User }>('/api/auth/me').then((r) => { if(active){setUser(r.user); setReady(true);} }).catch(() => {if(active)router.replace('/admin/login')});
    return ()=>{active=false};
  }, [isLogin, router]);

  useEffect(() => { if (!isLogin && user && isDepartment(user.role) && path !== '/admin/building/'+user.role && path !== '/admin/account') router.replace('/admin/building/'+user.role); }, [user,path,isLogin,router]);
  if (isLogin) return <><div className="login-theme"><ThemeButton/></div>{children}</>;
  if (!ready || !user) return <div className="center"><div className="spinner" /></div>;

  const scoped = isDepartment(user.role);
  const manager = user.role === 'admin' || user.role === 'finance';
  const nav = scoped ? [{href:'/admin/building/'+user.role,label:roleLabels[user.role],icon:user.role==='services'?Building2:Droplets},{href:'/admin/account',label:'حسابي',icon:KeyRound}] : [
    { href: '/admin', label: 'نظرة عامة', icon: LayoutDashboard },
    { href: '/admin/transactions', label: 'الحركات', icon: ArrowLeftRight },
    ...(user.role === 'admin' ? [{ href: '/admin/users', label: 'المستخدمون', icon: Users }] : []),
    ...(manager ? [{ href: '/admin/building', label: 'الأقسام', icon: Building2 }] : []),
    ...(user.role === 'admin' ? [{href:'/admin/debts',label:'مديونات العمارة',icon:BookOpen}] : []),
    ...(manager ? [{href:'/admin/news',label:'أخبارنا',icon:Newspaper}] : []),
    { href: '/admin/settings', label: 'الإعدادات', icon: Settings },
  ];
  const logout = async () => { await api('/api/auth/logout', { method: 'POST', body: {} }); router.replace('/admin/login'); };

  return (
    <AuthCtx.Provider value={{ user }}>
      <div className="shell">
        <aside className="side">
          <div className="brand"><img src="/logo.jpg" alt="" /><div><b>عمارة الفاروق</b><small>نظام إدارة العمارة</small></div></div>
          <nav className="nav">
            {nav.map((n) => (
              <Link key={n.href} href={n.href} className={path === n.href || (n.href==='/admin/building' && path.startsWith(n.href+'/')) ? 'on' : ''}><n.icon size={19} />{n.label}</Link>
            ))}
          </nav>
          <div className="me"><div><b>{user.name}</b><small>{roleLabels[user.role]}</small></div>
            <button onClick={logout} aria-label="تسجيل الخروج"><LogOut size={18} /></button></div>
        </aside>
        <main className="main"><div className="admin-theme"><ThemeButton/></div>{!scoped || path === "/admin/building/"+user.role || path === "/admin/account" ? children : null}</main>
        <nav className="bottom">
          {nav.map((n) => (
            <Link key={n.href} href={n.href} className={path === n.href || (n.href==='/admin/building' && path.startsWith(n.href+'/')) ? 'on' : ''}><n.icon size={21} /><span>{n.label}</span></Link>
          ))}
          <button onClick={logout}><LogOut size={21} /><span>خروج</span></button>
        </nav>
      </div>
    </AuthCtx.Provider>
  );
}
