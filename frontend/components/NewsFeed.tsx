'use client';
import { useEffect, useRef, useState } from 'react';
import { Megaphone, Newspaper, Search, X } from 'lucide-react';
import { api } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';

export type NewsItem = {
  id:number; title:string; body:string; kind:'news'|'notice'; images:number[];
  revision:number; created_at:string; updated_at:string;
};
type Page = {items:NewsItem[];more:boolean};
export const photoUrl=(id:number)=>'/api/news/images/'+id;

function Gallery({item}:{item:NewsItem}) {
  const [photo,select]=useState(0);
  const dialog=useRef<HTMLDialogElement>(null);
  return <div className="news-gallery">
    <button className="news-cover" type="button" aria-label="تكبير الصورة" onClick={()=>dialog.current?.showModal()}>
      <img loading="lazy" src={photoUrl(item.images[photo])} alt={item.title}/>
    </button>
    {item.images.length>1 && <div className="news-strip">{item.images.map((id,i)=>
      <button type="button" key={id} aria-label={'الصورة '+(i+1)} aria-pressed={photo===i} onClick={()=>select(i)}>
        <img loading="lazy" alt="" src={photoUrl(id)}/>
      </button>)}</div>}
    <dialog className="news-lightbox" ref={dialog} aria-label={item.title}>
      <button className="btn gold" aria-label="إغلاق" onClick={()=>dialog.current?.close()}><X/></button>
      <img src={photoUrl(item.images[photo])} alt={item.title}/>
    </dialog>
  </div>;
}
function Story({item,lead,actions}:{item:NewsItem;lead:boolean;actions?:React.ReactNode}){
  const [full,expand]=useState(false);
  const long=item.body.length>360 || item.body.split('\n').length>6;
  return <article className={'card story'+(lead?' lead-story':'')+(item.images.length?' illustrated':'')}>
    {item.images.length>0 && <Gallery item={item} key={item.revision}/>}
    <div className="story-content">
      <div className="story-meta">
        {item.kind==='notice'?<span className="notice"><Megaphone size={15}/>إعلان</span>:<span><Newspaper size={15}/>خبر</span>}
        <time dateTime={item.created_at}>{fmtDateTime(item.created_at)}</time>
      </div>
      <h2>{item.title}</h2>
      <p className={long && !full?'excerpt':''} dir="auto">{item.body}</p>
      {long && <button type="button" aria-expanded={full} className="story-more" onClick={()=>expand(!full)}>{full?'عرض أقل':'اقرأ المزيد'}</button>}
      {actions}
    </div>
  </article>;
}

export default function NewsFeed({actions}:{actions?:(item:NewsItem)=>React.ReactNode}){
  const [query,search]=useState(''),[kind,filter]=useState('');
  const [items,set]=useState<NewsItem[]>([]),[more,hasMore]=useState(false);
  const [busy,loading]=useState(true),[error,fail]=useState('');
  const sequence=useRef(0);
  async function load(before?:number) {
    const id=++sequence.current;
    loading(true);fail('');
    const params=new URLSearchParams({q:query.trim(),kind});
    if (before) params.set('before',String(before));
    try{
      const r=await api<Page>('/api/news?'+params);
      if(id!==sequence.current) return;
      set(old=>before?[...old,...r.items]:r.items);hasMore(r.more);
    }catch(e){if(id===sequence.current) fail((e as Error).message);}
    finally{if(id===sequence.current) loading(false);}
  }
  useEffect(()=>{
    set([]);loading(true);hasMore(false);
    const t=setTimeout(()=>void load(),query?220:0);
    const refresh=()=>{ if (!document.hidden) void load(); };
    window.addEventListener('pageshow',refresh);
    return ()=>{sequence.current++;clearTimeout(t);window.removeEventListener('pageshow',refresh);};
  },[kind,query]);
  return <section className="news-feed" aria-label="الأخبار والإعلانات">
    <div className="feed-tools">
      <div role="group" aria-label="تصفية الأخبار">
        {['الكل','الأخبار','الإعلانات'].map((label,i)=>{
          const key=['','news','notice'][i];
          return <button key={key} type="button" onClick={()=>filter(key)} aria-pressed={kind===key}>{label}</button>;
        })}
      </div>
      <label><Search size={18}/><input aria-label="ابحث في الأخبار" placeholder="ابحث في الأخبار" type="search"
        maxLength={120} className="input" value={query} onChange={e=>search(e.target.value)}/></label>
    </div>
    {error && <p role="alert" className="alert err">{error} <button className="btn ghost" onClick={()=>void load()}>إعادة المحاولة</button></p>}
    {busy && <p role="status" className="muted">جارٍ تحميل الأخبار…</p>}
    {!busy && !error && !items.length && <p className="card">{query || kind?'لا توجد نتائج مطابقة.':'لا توجد أخبار منشورة حتى الآن.'}</p>}
    {items.length>0 && <div className="stories">
      {!actions && <h2 className="feed-title">{query?'نتائج البحث':kind==='notice'?'آخر الإعلانات':'آخر الأخبار'}</h2>}
      {items.map((item,i)=><div key={item.id} className="story-slot">
        {i===1 && !actions && !query && <h2 className="feed-title">{kind==='notice'?'باقي الإعلانات':'المزيد من الأخبار'}</h2>}
        <Story item={item} lead={!actions && i===0} actions={actions?.(item)}/>
      </div>)}
    </div>}
    {more && <button className="btn ghost more-news" disabled={busy} onClick={()=>void load(items[items.length-1].id)}>عرض المزيد</button>}
  </section>;
}