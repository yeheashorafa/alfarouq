export const CATEGORIES = ['تعبئة مياه', 'خدمات', 'صيانة', 'كهرباء الدرج', 'نظافة', 'حارس العمارة', 'أخرى'];
const MONTHS = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];
export const money = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })} ₪`;
export const monthName = (ym: string) => MONTHS[Number(ym.slice(5, 7)) - 1];
export const fmtDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Gaza' });
export function fmtDateTime(iso: string | null) {
  if (!iso) return '—';
  const p = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Gaza', day: '2-digit', month: '2-digit', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true,
  }).formatToParts(new Date(iso));
  const g = (t: string) => p.find((x) => x.type === t)?.value || '';
  return `${g('day')}/${g('month')}/${g('year')} · ${g('hour')}:${g('minute')} ${g('dayPeriod').toLowerCase() === 'am' ? 'ص' : 'م'}`;
}
