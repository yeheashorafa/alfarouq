'use client';
import Link from 'next/link';
import {useAuth} from '@/components/auth';
import {departments,departmentLabels} from '@/lib/building';
import {Droplets,Building2} from 'lucide-react';
export default function BuildingIndex(){
 const {user}=useAuth();
 if(!user||!['admin','finance'].includes(user.role))return <p>غير مصرح</p>;
 return <><div className="head top"><h2>أقسام العمارة</h2></div><section className="kpis">{departments.map(d=><Link key={d} className="card kpi" href={'/admin/building/'+d}>{d==='services'?<Building2/>:<Droplets/>}<div><h3>{departmentLabels[d]}</h3><span>إدارة العائلات والفترات والتحصيل والتقارير</span></div></Link>)}</section></>;
}