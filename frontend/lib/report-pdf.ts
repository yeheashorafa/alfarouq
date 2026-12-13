type Cell = string | number | null;
export type Report = {
  title: string;
  subtitle: string;
  headers: string[];
  rows: Cell[][];
  totals: [string, number][];
};

// Use the browser's Arabic shaping and bidi layout. Embed each high-resolution page
// locally, so the download works on shared hosting without a browser or fonts on the server.
const width = 1400,
  height = 990,
  scale = 2;
const margin = 34,
  inner = width - margin * 2,
  navy = '#183153';
const font = 'Tahoma, Arial, sans-serif';
const display = (v: Cell) =>
  typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 3 }) : (v ?? '—');
const weight = (s: string) => {
  if (s === 'اسم العائلة' || s === 'مسؤول الدفع') return 2.35;
  if (s.includes('ملاحظ')) return 2;
  if (s === 'الاستهلاك' || s === 'المتبقي') return 1.28;
  if (s === 'الحالة' || s === 'البند' || s === 'التاريخ') return 1.6;
  return 1;
};
function wrap(ctx: CanvasRenderingContext2D, value: Cell, available: number) {
  const lines: string[] = [];
  // Keep each Arabic word together. Only split individual words longer than a cell.
  if (typeof value === 'number') return [display(value)];
  for (const paragraph of display(value).split(/\r?\n/)) {
    let text = '';
    for (const word of paragraph.trim().split(/\s+/)) {
      const candidate = text ? text + ' ' + word : word;
      if (ctx.measureText(candidate).width <= available) {
        text = candidate;
        continue;
      }
      if (text) lines.push(text);
      text = '';
      for (const c of word) {
        if (text && ctx.measureText(text + c).width > available) {
          lines.push(text);
          text = '';
        }
        text += c;
      }
    }
    lines.push(text);
  }
  return lines;
}

export async function createPdf(reports: Report[]) {
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw Error('تعذّر تجهيز الصفحات');
  ctx.scale(scale, scale);
  ctx.textBaseline = 'middle';
  ctx.direction = 'rtl';
  const pages: Blob[] = [];
  const fill = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  const label = (
    value: string,
    x: number,
    y: number,
    size: number,
    color = navy,
    bold = false,
    maxWidth = inner
  ) => {
    ctx.font = (bold ? 'bold ' : '') + size + 'px ' + font;
    ctx.fillStyle = color;
    ctx.fillText(value, x, y, maxWidth);
  };
  for (const report of reports) {
    const weights = report.headers.map(weight);
    const total = weights.reduce((s, n) => s + n, 0);
    const cols = weights.map((n) => (n * inner) / total);
    const size = report.headers.length > 12 ? 15 : 17;
    let index = 0;
    do {
      fill('#ffffff', 0, 0, width, height);
      fill(navy, 0, 0, width, 89);
      fill('#b59351', 0, 89, width, 4);
      ctx.textAlign = 'right';
      label(report.title, width - margin, 29, 26, '#fff', true);
      label(report.subtitle, width - margin, 64, 19, '#fff');
      ctx.textAlign = 'center';
      const box = inner / report.totals.length;
      report.totals.forEach(([key, value], i) => {
        const x = width - margin - box * (i + 1);
        fill('#eef3f8', x + 2, 108, box - 4, 63);
        label(key, x + box / 2, 126, 15, '#46566c');
        label(display(value), x + box / 2, 153, 19, navy, true, box - 12);
      });
      let y = 187;
      const row = (values: Cell[], header = false) => {
        ctx.font = (header ? 'bold ' : '') + size + 'px ' + font;
        const lines = cols.map((w, i) => wrap(ctx, values[i], w - 10));
        const h = Math.max(header ? 47 : 38, Math.max(...lines.map((l) => l.length)) * (size + 5) + 14);
        if (y + h > height - 53) return false;
        fill(header ? navy : index % 2 ? '#f1f5f9' : '#ffffff', margin, y, inner, h);
        let x = width - margin;
        cols.forEach((w, i) => {
          x -= w;
          fill(header ? '#375377' : '#dce4ee', x, y, 1, h);
          const cell = lines[i];
          const color = header
            ? '#fff'
            : report.headers[i] === 'الحالة'
              ? values[i] === 'دفع'
                ? '#176b4d'
                : '#a52330'
              : '#162b45';
          cell.forEach((line, j) =>
            label(
              line,
              x + w / 2,
              y + h / 2 + (j - (cell.length - 1) / 2) * (size + 5),
              size,
              color,
              header || !i,
              w - 8
            )
          );
        });
        y += h;
        fill('#dce4ee', margin, y - 1, inner, 1);
        return true;
      };
      row(report.headers, true);
      const first = index;
      while (index < report.rows.length && row(report.rows[index])) index++;
      if (!report.rows.length) label('لا توجد سجلات لهذه الفترة', width / 2, y + 60, 20);
      else if (index === first) throw Error('النص أطول من مساحة الصفحة. استخدم كشف Excel.');
      ctx.textAlign = 'right';
      label('عمارة الفاروق   •   المبالغ بالشيكل', width - margin, height - 27, 15, '#53657a');
      ctx.textAlign = 'left';
      label('صفحة ' + (pages.length + 1), margin, height - 27, 15, '#53657a');
      const page = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (file) => (file ? resolve(file) : reject(Error('تعذّر إنشاء الصفحة'))),
          'image/jpeg',
          0.95
        )
      );
      pages.push(page);
    } while (index < report.rows.length);
  }
  canvas.width = 0;
  return pdfPages(pages);
}

// A4 landscape. Only fixed ASCII operators and numeric dimensions enter PDF commands.
function pdfPages(pages: Blob[]) {
  const parts: BlobPart[] = [];
  let bytes = 0;
  const offsets: number[] = [0];
  const add = (p: string | Blob) => {
    parts.push(p);
    bytes += typeof p === 'string' ? p.length : p.size;
  };
  function object(body: string, file?: Blob) {
    offsets.push(bytes);
    add(offsets.length - 1 + ' 0 obj\n' + body);
    if (file) {
      add('\nstream\n');
      add(file);
      add('\nendstream');
    }
    add('\nendobj\n');
  }
  add('%PDF-1.4\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object(
    '<< /Type /Pages /Count ' +
      pages.length +
      ' /Kids [' +
      pages.map((_, i) => 3 + i * 3 + ' 0 R').join(' ') +
      '] >>'
  );
  pages.forEach((page, i) => {
    const ref = 3 + 3 * i;
    object(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /XObject << /Im ' +
        (ref + 1) +
        ' 0 R >> >> /Contents ' +
        (ref + 2) +
        ' 0 R >>'
    );
    object(
      '<< /Type /XObject /Subtype /Image /Width ' +
        width * scale +
        ' /Height ' +
        height * scale +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
        page.size +
        ' >>',
      page
    );
    const stream = 'q 842 0 0 595 0 0 cm /Im Do Q';
    object('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream');
  });
  const start = bytes;
  add('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
  for (const n of offsets.slice(1)) add(String(n).padStart(10, '0') + ' 00000 n \n');
  add('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + start + '\n%%EOF\n');
  return new Blob(parts, { type: 'application/pdf' });
}
