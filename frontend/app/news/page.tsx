import type { Metadata } from 'next';
import NewsFeed from '@/components/NewsFeed';
import ThemeButton from '@/components/ThemeButton';

export const metadata:Metadata={title:'أخبار المنطقة | الفاروق',description:'تابع أخبار المنطقة وإعلاناتها من مجلس الفاروق.'};
export default function News(){
  return <>
    <header className="news-hero"><div className="container">
      <div className="news-brand"><img src="/logo.jpg" alt=""/><span>مجلس الفاروق</span><ThemeButton/></div>
      <h1>أخبار المنطقة</h1>
      <p>آخر المستجدات والإعلانات من المجلس</p>
    </div></header>
    <main className="container public-news"><NewsFeed/></main>
  </>;
}