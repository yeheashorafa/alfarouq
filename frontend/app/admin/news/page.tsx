'use client';
import { useRef, useState } from 'react';
import { ExternalLink, ImagePlus, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth';
import NewsFeed, { type NewsItem, photoUrl } from '@/components/NewsFeed';

async function resize(file:File) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>15*1024*1024)
    throw Error('اختر صورة JPEG أو PNG أو WebP بحجم لا يزيد عن 15 ميغابايت.');
  const bitmap=await createImageBitmap(file);
  try {
    const canvas=document.createElement('canvas');
    const ctx=canvas.getContext('2d');
    if (!ctx) throw Error('تعذّر تجهيز الصورة.');
    for(const limit of [1600,1200,900,640]){
      const factor=Math.min(1,limit/Math.max(bitmap.width,bitmap.height));
      canvas.width=Math.max(1,Math.round(bitmap.width*factor));
      canvas.height=Math.max(1,Math.round(bitmap.height*factor));
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const jpeg=canvas.toDataURL('image/jpeg',.84).split(',')[1];
      if(jpeg && jpeg.length<950000) return jpeg;
    }
    throw Error('جرّب صورة أصغر.');
  } finally {bitmap.close();}
}
const blank={title:'',body:'',kind:'news',images:[] as (number|string)[]};
export default function NewsEditor(){
  const {user}=useAuth();
  const [post,change]=useState(blank);
  const [current,select]=useState<NewsItem|null>(null);
  const [busy,working]=useState(false),[version,refresh]=useState(0);
  const [error,fail]=useState(''),[message,done]=useState('');
  const form=useRef<HTMLFormElement>(null);
  const submitId=useRef('');
  if (!user || !['finance','admin'].includes(user.role)) return <p>النشر للمدير والمسؤول المالي.</p>;
  const clear=()=>{change(blank);select(null);submitId.current='';fail('');};
  const update=(next:typeof blank)=>{change(next);submitId.current='';done('');};
  const dirty=current?post.title!==current.title || post.body!==current.body || post.kind!==current.kind ||
    String(post.images)!==String(current.images):!!(post.title||post.body||post.images.length);
  async function attach(files:File[]){
    if(!files.length) return;
    if(files.length+post.images.length>4) return fail('يمكن إضافة أربع صور كحد أقصى.');
    working(true);fail('');
    try{
      const images=[...post.images];
      for (const file of files) images.push(await resize(file));
      update({...post,images});
    } catch(e) {fail(e instanceof DOMException?'تعذّر فتح الصورة. اختر صورة أخرى.':(e as Error).message);}
    finally{working(false);}
  }
  async function save(e:React.FormEvent) {
    e.preventDefault();
    if(busy) return;
    working(true);fail('');done('');
    try {
      if(current) await api('/api/admin/news/'+current.id,{method:'PATCH',body:{...post,revision:current.revision}});
      else {
        if(!submitId.current) submitId.current=crypto.randomUUID();
        await api('/api/admin/news',{body:{...post,request_id:submitId.current}});
      }
      done(current?'تم حفظ التعديلات':'تم نشر الخبر'); clear();refresh(n=>n+1);
    } catch(e){fail((e as Error).message);}
    finally{working(false);}
  }
  async function remove(item:NewsItem) {
    if(busy || !confirm('هل أنت متأكد من حذف «'+item.title+'» من أخبار المنطقة؟')) return;
    working(true);fail('');done('');
    try{
      await api('/api/admin/news/'+item.id,{method:'DELETE',body:{revision:item.revision}});
      if(current?.id===item.id) clear();
      refresh(n=>n+1);done('تم حذف الخبر');
    }catch(e){fail((e as Error).message);}
    finally{working(false);form.current?.scrollIntoView({block:'start'});}
  }
  return <>
    <div className="head top"><h2>أخبارنا</h2>
      <a className="btn ghost sm" href="/news" target="_blank" rel="noreferrer">صفحة المنطقة <ExternalLink size={16}/></a>
    </div>
    <form ref={form} className="card news-editor" onSubmit={save}>
      <h3>{current?'تعديل المنشور':'منشور جديد'}</h3>
      <p className="muted">يظهر هذا المحتوى لكل زوار صفحة المنطقة.</p>
      {error && <p role="alert" className="alert err">{error}</p>}
      {message && <p role="status" className="alert ok">{message}</p>}
      <fieldset disabled={busy}>
        <label>نوع المنشور<select className="input" value={post.kind} onChange={e=>update({...post,kind:e.target.value})}>
          <option value="news">خبر</option><option value="notice">إعلان</option>
        </select></label>
        <label>العنوان<input required className="input" maxLength={160} value={post.title} onChange={e=>update({...post,title:e.target.value})}/></label>
        <label>نص الخبر<textarea required className="input" dir="auto" rows={5} maxLength={8000} value={post.body} onChange={e=>update({...post,body:e.target.value})}/></label>
        <label className="news-upload"><ImagePlus size={18}/>صور اختيارية (حتى 4)
          <input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={post.images.length===4}
            onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';void attach(files);}}/>
        </label>
        <div className="photo-editor">{post.images.map((src,i)=><div key={i}>
          <img src={typeof src==='number'?photoUrl(src):'data:image/jpeg;base64,'+src} alt={'صورة '+(i+1)}/>
          <button type="button" aria-label={'حذف الصورة '+(i+1)} onClick={()=>update({...post,images:post.images.filter((_,j)=>i!==j)})}><X size={15}/></button>
        </div>)}</div>
        <div className="actions">
          <button type="submit" className="btn gold">{busy?'جارٍ الحفظ…':current?'حفظ التعديلات':'نشر الآن'}</button>
          {current && <button type="button" className="btn ghost" onClick={clear}>تراجع</button>}
        </div>
      </fieldset>
    </form>
    <h3 className="feed-title">المنشورات السابقة</h3>
    <NewsFeed key={version} actions={item=><div className="actions">
      <button className="btn ghost sm" disabled={busy} onClick={()=>{
        if(dirty&&!confirm('تجاهل التغييرات غير المحفوظة؟'))return;
        select(item);fail('');update({title:item.title,body:item.body,kind:item.kind,images:item.images});
        form.current?.scrollIntoView({block:'start'});
      }}>تعديل المنشور</button>
      <button className="btn danger sm" disabled={busy} onClick={()=>void remove(item)}>حذف المنشور</button>
    </div>}/>
  </>;
}