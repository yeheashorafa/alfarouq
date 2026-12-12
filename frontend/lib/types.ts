export type Tx = {
  id: number; type: 'income' | 'expense'; amount: number; date: string; category: string;
  note: string | null; status: 'active' | 'cancelled'; cancel_reason: string | null;
  payer_id: number; payer_name: string; transfer_id?: number | null; created_by_name?: string | null;
};
export type Payer = { id: number; name: string; duty: string };
export type Summary = {
  building: string; officer: string; updatedAt: string | null; opening: number;
  income: number; expense: number; balance: number; count: number;
  monthly: { month: string; income: number; expense: number; balance: number }[];
  categories: { name: string; value: number }[];
  payers: (Payer & { received: number; spent: number })[];
  recent: Tx[];
  audit: { id: number; action: string; details: string; author: string | null; at: string }[];
  token?: string;
};
export type Department = 'water_internal' | 'water_external' | 'services';
export type Role = 'admin' | 'editor' | 'finance' | Department;
export type User = { id: number; username: string; name: string; role: Role };
