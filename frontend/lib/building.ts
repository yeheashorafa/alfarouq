import type {Department,Role} from './types';
export const departmentLabels:Record<Department,string>={water_internal:'المياه الداخلية',water_external:'المياه الخارجية',services:'الخدمات'};
export const roleLabels:Record<Role,string>={admin:'مدير',editor:'محرر مالي',finance:'مسؤول مالي',...departmentLabels};
export const isDepartment=(v:string):v is Department=>Object.prototype.hasOwnProperty.call(departmentLabels,v);
export const departments=Object.keys(departmentLabels) as Department[];
