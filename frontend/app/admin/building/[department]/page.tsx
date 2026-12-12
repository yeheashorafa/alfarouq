'use client';
import {useParams} from 'next/navigation';
import {isDepartment} from '@/lib/building';
import {useAuth} from '@/components/auth';
import DepartmentPanel from '@/components/DepartmentPanel';
export default function DepartmentPage(){
 const {department}=useParams<{department:string}>();
 const {user}=useAuth();
 if(!isDepartment(department)||!user||(!['admin','finance'].includes(user.role)&&user.role!==department))return <p role="alert">غير مصرح لهذا القسم</p>;
 return <DepartmentPanel key={department} department={department}/>;
}