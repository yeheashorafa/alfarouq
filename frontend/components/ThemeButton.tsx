'use client';
import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

export default function ThemeButton() {
  const [dark,set] = useState(false);
  useEffect(() => {
    const refresh = () => set(document.documentElement.dataset.theme==='dark');
    const sync = (e:StorageEvent) => {
      if (e.key==='af-theme' && (e.newValue==='light' || e.newValue==='dark')) {
        document.documentElement.dataset.theme=e.newValue;
        refresh();
      }
    };
    refresh();
    window.addEventListener('storage',sync);
    return () => window.removeEventListener('storage',sync);
  },[]);
  const label=dark?'الوضع الفاتح':'الوضع الداكن';
  return <button type="button" className="theme-choice" aria-label={label} title={label} onClick={()=>{
    const next=dark?'light':'dark';
    document.documentElement.dataset.theme=next;
    try { localStorage.setItem('af-theme',next); } catch {}
    set(!dark);
  }}>{dark?<Sun size={19}/>:<Moon size={19}/>}</button>;
}
