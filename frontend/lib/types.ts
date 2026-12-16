export type Tx = {
  id: number; type: 'income' | 'expense'; amount: number; date: string; category: string;
  original_category?: string; note: string | null; status: 'active' | 'cancelled'; cancel_reason: string | null;
  payer_id: number; payer_name: string; account_code?: AccountCode; transfer_id?: number | null; created_by_name?: string | null;
};
type AccountCode = 'karim_services' | 'karim_water' | 'karim_review' | null;
export type Payer = { id: number; name: string; duty: string; account_code?: AccountCode; entries?: number };
export type Movement = Pick<Tx,'type'|'date'|'category'|'amount'> & { source: string; payer: string; note?: string };
export type Summary = {
  building: string; officer: string; updatedAt: string | null; opening: number;
  income: number; expense: number; balance: number; count: number;
  monthly: { month: string; income: number; expense: number; balance: number }[];
  categories: { name: string; value: number }[];
  payers: (Payer & { received: number; spent: number })[];
  recent: Tx[];
  movements?: Movement[];
  audit: { id: number; action: string; details: string; author: string | null; at: string }[];
  buckets?: Record<'services'|'water'|'other', {income:number;expense:number;net?:number}>;
  auditGroups?: Record<Department|'finance',Summary['audit']>;
  token?: string;
};
export type Department = 'water_internal' | 'water_external' | 'services';
export type Role = 'admin' | 'editor' | 'finance' | Department;
export type User = { id: number; username: string; name: string; role: Role };
