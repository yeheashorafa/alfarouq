import Link from 'next/link';
import ThemeButton from './ThemeButton';
export const officials = [
  {key:'finance',label:'أبو كريم',title:'أبو كريم الشرفا',section:'الحركات التي سجّلها المالي'},
  {key:'water_external',label:'أبو آدم',title:'أبو آدم الحلاق',section:'المياه الخارجية'},
  {key:'water_internal',label:'أبو العز',title:'أبو العز شحادة',section:'المياه الداخلية'},
  {key:'services',label:'أبو مصعب',title:'أبو مصعب صبح',section:'الخدمات'},
];
export default function CouncilNav({token,section=''}:{token:string;section?:string}) {
  return <header className="council-nav"><div className="container">
    <nav aria-label="صفحات المجلس">
      {[{key:'',label:'الرئيسية'},...officials].map(x=>
        <Link key={x.key} prefetch={false} aria-current={x.key===section?'page':undefined}
          href={'/r/'+encodeURIComponent(token)+(x.key?'/'+x.key:'')}>{x.label}</Link>)}
    </nav><ThemeButton/>
  </div></header>;
}