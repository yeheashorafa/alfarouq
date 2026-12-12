'use client';
import {useState} from 'react';
import {api} from '@/lib/api';
export default function Account(){
 const [current,setCurrent]=useState(''),[next,setNext]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
 return <><div className="head top"><h2>حسابي</h2></div><form className="card form" onSubmit={async e=>{e.preventDefault();setBusy(true);try{await api('/api/auth/password',{body:{current,next}});setCurrent('');setNext('');setMessage('تم تغيير كلمة المرور');}catch(e){setMessage((e as Error).message)}finally{setBusy(false)}}}><h3>تغيير كلمة المرور</h3><div className="fgrid"><label>الحالية<input className="input" type="password" autoComplete="current-password" value={current} onChange={e=>setCurrent(e.target.value)} required/></label><label>الجديدة<input className="input" type="password" autoComplete="new-password" minLength={8} value={next} onChange={e=>setNext(e.target.value)} required/></label></div><button className="btn gold" disabled={busy}>حفظ</button><p role="status">{message}</p></form></>;
}