import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { base, path, type Charge } from '@/lib/operations';

export type Reading = { previous: string; current: string };
export type ReadingDraft = {
  readings: Reading[];
  source: Charge;
  rate: string;
  saving?: boolean;
  error?: string;
};
export function readingsOf(r: Charge): Reading[] {
  return r.fills?.length
    ? r.fills.map(x => ({previous:x.previous_reading, current:x.current_reading}))
    : [{previous:r.previous_reading ?? '', current:r.current_reading ?? ''}];
}
export function measure({previous,current}: Reading) {
  const ticks = Math.round(Number(current)*1000) - Math.round(Number(previous)*1000);
  const valid = ticks >= 0 && [previous,current].every(value =>
    value !== '' && Number(value) >= 0 && Number(value) <= 1e10 &&
    Number(Number(value).toFixed(3)) === Number(value));
  return {previous,current,ticks,valid};
}

export async function patchRow({source,readings,rate}: ReadingDraft, note: string) {
  const response = await api<{row?: Charge}>(path(source), {
    method: 'PATCH',
    body: {
      current_reading: source.department === 'services' ? null : Number(readings[0].current),
      ...(source.department === 'water_external' ? {
        previous_reading: Number(readings[0].previous),
        expected_fills: source.fill_version,
        extra_readings: readings.slice(1).map(x => ({
          previous_reading:Number(x.previous),current_reading:Number(x.current),
        })),
      } : {}),
      expected_previous: source.previous_reading,
      expected_rate: rate,
      note,
      expected_reading: source.current_reading,
      expected_note: source.note,
    },
  });
  // During a rolling deployment the previous API returns only {ok:true}.
  const saved = response.row ?? (await api<{rows: Charge[]}>(base + '/period/' + source.period_id))
    .rows.find(row => row.id === source.id);
  if (!saved || saved.id !== source.id || saved.period_id !== source.period_id)
    throw Error('تعذّر التحقق من القراءة. حدّث الكشف قبل الدفع.');
  return saved;
}

type Drafts = Record<number, ReadingDraft | undefined>;
export function useReadingDrafts(rate: string, onSaved: (row: Charge) => void) {
  // Drafts belong to the sheet, so filtering out a row never discards an edit.
  const latest = useRef<Drafts>({});
  const [drafts, setDrafts] = useState<Drafts>({});
  const [savedId, markSaved] = useState<number | null>(null);
  const jobs = useRef(new Map<number, Promise<Charge | null>>());

  function replace(id: number, value?: ReadingDraft) {
    const next = {...latest.current};
    if (value) next[id] = value;
    else delete next[id];
    latest.current = next;
    setDrafts(next);
  }

  function edit(row: Charge, readings: Reading[] | null) {
    const prior = latest.current[row.id];
    const source = prior?.source ?? row;
    markSaved(null);
    if (!readings || (!prior?.saving && JSON.stringify(readings) === JSON.stringify(readingsOf(source)))) {
      replace(row.id);
      return;
    }
    replace(row.id, {source, readings, rate:prior?.rate ?? rate, saving:prior?.saving});
  }

  // A blur and a tap on Pay may arrive together. Share the write, and serialize
  // subsequent edits of this family against the returned fill version.
  async function flush(row: Charge): Promise<Charge | null> {
    const id = row.id;
    const draft = latest.current[id];
    if (!draft) return row;
    if (!draft.readings.every(x => measure(x).valid)) return null;
    const running = jobs.current.get(id);
    if (running) {
      const saved = await running;
      const newer = latest.current[id];
      if (!saved || !newer) return saved;
      // Never submit text still being typed in the next field.
      return newer.readings === draft.readings ? flush(saved) : null;
    }
    replace(id, {...draft, saving:true, error:undefined});
    const job = patchRow(draft,draft.source.note).then(saved => {
      const current = latest.current[id];
      onSaved(saved);
      if (current && current.readings !== draft.readings) {
        replace(id, {...current,source:saved,saving:false});
      } else {
        replace(id);
        markSaved(id);
      }
      return saved;
    }).catch((err: Error) => {
      const current = latest.current[id];
      if (current) replace(id, {...current, saving:false,
        error:err.message || 'تعذّر الحفظ. تحقق من الاتصال.'});
      return null;
    }).finally(() => jobs.current.delete(id));
    jobs.current.set(id,job);
    return job;
  }

  async function beforePayment(row: Charge) {
    if (latest.current[row.id]?.error) return null;
    const saved = await flush(row);
    return latest.current[row.id] ? null : saved;
  }
  return {drafts, savedId, edit, flush, beforePayment};
}
