import { money } from '@/lib/format';

export function Totals({ items }: { items: [string, number][] }) {
  return (
    <div className="totals">
      {items.map(([label, n]) => (
        <div key={label}>
          <span>{label}</span>
          <bdi>{money(n)}</bdi>
        </div>
      ))}
    </div>
  );
}
