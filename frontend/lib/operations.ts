import type { Department } from './types';
export type Period = { id: number; department: Department; has_rows?: number; starts: string; ends: string; rate: string; unit: 'month'|'m3'|'kg'; status: 'open' | 'closed' };
export type Person = { id: number; name: string; reference_code: string };
export type Family = Person & { shared: boolean; has_closed: boolean; active: number; initial_reading: string; opening_due: string; remaining: string };
export type Fill = {
  previous_reading: string; current_reading: string; consumption: string; amount: string;
};
export type Charge = {
  fills?: Fill[];
  fill_version?: string;
  department: Department;
  id: number;
  period_id: number;
  family_id: number;
  family_name: string;
  reference_code: string;
  previous_reading: string | null;
  current_reading: string | null;
  last_payment_id: number | null;
  consumption: string | null;
  amount: string;
  paid: string;
  previous_due: string;
  previous_remaining: string;
  current_remaining: string;
  adjustment: string;
  total_due: string;
  remaining: string;
  note: string;
  payment_status: 'paid' | 'partial' | 'unpaid';
  starts: string;
  status: Period['status'];
};
export type Transfer = {
  id: number;
  amount: string;
  status: 'pending' | 'accepted' | 'rejected';
  transaction_id: number | null;
  created_at: string;
  sender: string;
  receiver: string | null;
  decision_date: string | null;
  note: string | null;
};
export type Funds = {
  available: number;
  collected: number;
  pending: number;
  accepted: number;
  transfers: Transfer[];
};
export type Section = Funds & {
  department: Department;
  active: number;
  outstanding: number;
  payer: { id: number | null; name: string | null };
};
export type Statement = {
  family: Family;
  rows: Charge[];
  amount: string;
  remaining: string;
  adjustment: string;
  paid: string;
  payments: {
    id: number;
    charge_id: number;
    received_amount: string;
    allocation: 'current'|'oldest'|'full';
    starts: string;
    amount: string;
    created_at: string;
    author: string;
    reversal: string | null;
    reversed_by: string | null;
  }[];
  adjustments: { id: number; starts: string; amount: string; author: string; reason: string }[];
};
export type Run = (task: () => Promise<unknown>, message?: string) => Promise<boolean>;
export const base = '/api/building';
export const path = (row: Charge) => base + '/period/' + row.period_id + '/charge/' + row.id;
export const statuses = { paid: 'مسدد', partial: 'دفع جزئي', unpaid: 'غير مسدد' };
export function shiftDate(day: string, offset: number) {
  const dt = new Date(day + 'T00:00:00Z');
  dt.setUTCDate(dt.getUTCDate() + offset);
  return dt.toISOString().slice(0, 10);
}
export function endDate(start: string, monthly: boolean) {
  if (!monthly) return shiftDate(start, 7);
  const dt = new Date(start + 'T00:00:00Z');
  dt.setUTCMonth(dt.getUTCMonth() + 1, 0);
  return dt.toISOString().slice(0, 10);
}
export function sum(rows: Charge[], key: 'amount' | 'paid' | 'previous_due' | 'previous_remaining' | 'adjustment' | 'remaining') {
  return rows.reduce((a, c) => a + Math.round(Number(c[key]) * 100), 0) / 100;
}
