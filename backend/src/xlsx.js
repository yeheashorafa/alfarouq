// Narrow XLSX interchange format. RTL sheets, numeric cells and literal strings.
// No spreadsheet formulas are generated, evaluated or followed.
const Zip = require('adm-zip');
const { SaxesParser } = require('saxes');
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const escapeXml = (v) =>
  String(v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

function workbook(title, rows) {
  return sheetsWorkbook([{ title, rows }]);
}
function sheetsWorkbook(sheets) {
  const zip = new Zip();
  const add = (path, xml) =>
    zip.addFile(path, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xml));
  const each = (fn) => sheets.map((sheet, i) => fn(i + 1, sheet)).join('');
  add(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
      mime +
      '.main+xml"/>' +
      each(
        (i) =>
          '<Override PartName="/xl/worksheets/sheet' + i + '.xml" ContentType="' + mime + '.worksheet+xml"/>'
      ) +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'
  );
  const links = (data) => '<Relationships xmlns="' + relationships + '">' + data + '</Relationships>';
  const link = (i, type, target) =>
    '<Relationship Id="rId' + i + '" Type="' + office + '/' + type + '" Target="' + target + '"/>';
  add('_rels/.rels', links(link(1, 'officeDocument', 'xl/workbook.xml')));
  add(
    'xl/_rels/workbook.xml.rels',
    links(
      each((i) => link(i, 'worksheet', 'worksheets/sheet' + i + '.xml')) +
        link(sheets.length + 1, 'styles', 'styles.xml')
    )
  );
  add(
    'xl/workbook.xml',
    '<workbook xmlns="' +
      spreadsheet +
      '" xmlns:r="' +
      office +
      '"><sheets>' +
      each((i, s) => '<sheet name="' + escapeXml(s.title) + '" sheetId="' + i + '" r:id="rId' + i + '"/>') +
      '</sheets></workbook>'
  );
  add('xl/styles.xml', styles());
  sheets.forEach((sheet, index) => {
    add('xl/worksheets/sheet' + (index + 1) + '.xml', worksheet(sheet));
  });
  return zip.toBuffer();
}

function styles() {
  const font = (size, color, bold = false) => '<font>' + (bold ? '<b/>' : '') +
    '<sz val="' + size + '"/><color rgb="FF' + color + '"/><name val="Arial"/></font>';
  const fill = color => '<fill><patternFill patternType="solid"><fgColor rgb="FF' + color +
    '"/><bgColor indexed="64"/></patternFill></fill>';
  const border = (side, color, style = 'thin') => '<' + side + ' style="' + style + '"><color rgb="FF' + color + '"/></' + side + '>';
  const xf = (fontId, fillId, borderId, align = 'center') =>
    '<xf xfId="0" numFmtId="0" fontId="' + fontId + '" fillId="' + fillId + '" borderId="' + borderId +
    '" applyAlignment="1" applyFont="1" applyFill="1" applyBorder="1"><alignment vertical="center" horizontal="' +
    align + '" wrapText="1"/></xf>';
  const formats = [
    xf(0,0,0), xf(1,2,0,'right'), xf(2,2,2,'right'), xf(3,3,1), xf(4,3,1), xf(5,2,1),
    ...[0,4].flatMap(bg => [xf(0,bg,1),xf(6,bg,1),xf(7,bg,1),xf(8,bg,1)]),
  ];
  return '<styleSheet xmlns="' + spreadsheet + '"><fonts count="9">' +
    font(11,'162B45') + font(18,'FFFFFF',true) + font(12,'FFFFFF') + font(11,'46566C') +
    font(14,'183153',true) + font(12,'FFFFFF',true) + font(11,'183153',true) +
    font(11,'176B4D',true) + font(11,'A52330',true) + '</fonts>' +
    '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    fill('183153') + fill('EEF3F8') + fill('F1F5F9') + '</fills>' +
    '<borders count="3"><border/><border>' + ['left','right','top','bottom'].map(side => border(side,'DCE4EE')).join('') +
    '</border><border>' + border('bottom','B59351','medium') + '</border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="' + formats.length + '">' + formats.join('') + '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}
const column = i => String.fromCharCode(65 + i);
function worksheet({title,subtitle,headers,totals,rows}) {
  const report = !!headers;
  const labels = headers || rows[0] || [];
  const count = Math.max(1, labels.length, ...rows.slice(0,500).map(r => r.length));
  const widths = Array.from({length:count}, (_,i) => {
    const key = labels[i] || '';
    if (/ملاحظ|سبب|تفاصيل/.test(key)) return 36;
    if (!i || /العائلة|المسؤول|المستلم منه/.test(key)) return 32;
    if (/الحالة|التاريخ|الوقت|الفترة|النهاية/.test(key)) return 21;
    return count <= 6 ? 19 : 15;
  });
  const merges = [];
  const merge = (row, left, right) => {
    if (left < right) merges.push('<mergeCell ref="' + column(left) + row + ':' + column(right) + row + '"/>');
  };
  const prefix = [];
  if (report) {
    prefix.push([title], [subtitle], [], [], labels);
    merge(1,0,count-1);
    merge(2,0,count-1);
    totals.forEach(([key,value], i) => {
      const start = Math.floor(i * count / totals.length);
      const end = Math.floor((i + 1) * count / totals.length) - 1;
      prefix[2][start] = key;
      prefix[3][start] = value;
      merge(3,start,end);
      merge(4,start,end);
    });
  }
  const header = report ? 4 : 0;
  const cells = [...prefix, ...rows].map((row,i) => {
    let height = i === header ? 33 : report && i < header ? [39,32,24,29][i] : 28;
    const data = Array.from({length:count}, (_,j) => {
      const v = row[j];
      let style = i === header ? 5 : i+1;
      if (i > header) {
        const status = labels[j] === 'الحالة' && v;
        style = 6 + ((i - header - 1) % 2) * 4 +
          (status ? (v === 'دفع' || v === 'مسدد' ? 2 : 3) : j === 0 ? 1 : 0);
        if (typeof v === 'string') {
          const lines = v.split(/\r?\n/).reduce((n,t) => n + Math.max(1,Math.ceil(t.length/(widths[j]*0.82))),0);
          height = Math.min(408, Math.max(height, lines * 18 + 8));
        }
      }
      const start = '<c r="' + column(j) + (i+1) + '" s="' + style + '"';
      if (v == null) return start + '/>';
      if (typeof v === 'number' && Number.isFinite(v)) return start + '><v>' + v + '</v></c>';
      return start + ' t="inlineStr"><is><t xml:space="preserve">' + escapeXml(v) + '</t></is></c>';
    }).join('');
    return '<row r="' + (i+1) + '" ht="' + height + '" customHeight="1">' + data + '</row>';
  }).join('');
  const cols = widths.map((width,j) => '<col min="' + (j+1) + '" max="' + (j+1) +
    '" width="' + width + '" customWidth="1"/>').join('');
  return '<worksheet xmlns="' + spreadsheet + '"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    '<sheetViews><sheetView workbookViewId="0" showGridLines="0" rightToLeft="1"><pane ySplit="' +
    (header+1) + '" topLeftCell="A' + (header+2) + '" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="28"/><cols>' + cols + '</cols><sheetData>' + cells + '</sheetData>' +
    (merges.length ? '<mergeCells count="' + merges.length + '">' + merges.join('') + '</mergeCells>' : '') +
    '<printOptions horizontalCentered="1"/><pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>' +
    '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>';
}

function download(res, name, title, rows) {
  res
    .attachment(name + '.xlsx')
    .type(mime)
    .send(workbook(title, rows));
}

function parseXml(bytes, handlers) {
  const parser = new SaxesParser();
  const local = (name) => name.split(':').at(-1);
  let depth = 0;
  parser.on('doctype', () => {
    throw Error('No DTD');
  });
  parser.on('opentag', (tag) => {
    if (++depth > 48) throw Error('XML depth');
    handlers.open?.(local(tag.name), tag.attributes);
  });
  parser.on('closetag', (tag) => {
    depth--;
    handlers.close?.(local(tag.name));
  });
  parser.on('text', (t) => handlers.text?.(t));
  parser.on('cdata', (t) => handlers.text?.(t));
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close();
}

function readSheet(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > 1048576 || buffer.readUInt32LE(0) !== 0x04034b50)
    throw Error('Invalid workbook');
  const zip = new Zip(buffer),
    entries = zip.getEntries();
  if (entries.length > 80) throw Error('Too many files');
  let total = 0;
  const names = new Set();
  for (const e of entries) {
    total += e.header.size;
    if (
      names.has(e.entryName) ||
      total > 8388608 ||
      e.header.encrypted ||
      /vbaProject|externalLinks|embeddings|\.\./i.test(e.entryName)
    )
      throw Error('Unsupported archive');
    names.add(e.entryName);
  }
  // Only in-memory reads of known parts of the single input sheet.
  if (
    !names.has('xl/workbook.xml') ||
    !names.has('[Content_Types].xml') ||
    entries.filter((e) => /^xl\/worksheets\/[^/]+\.xml$/.test(e.entryName)).length !== 1
  )
    throw Error('Single worksheet expected');
  const shared = [];
  let inText = false,
    word = '';
  if (names.has('xl/sharedStrings.xml'))
    parseXml(zip.readFile('xl/sharedStrings.xml'), {
      open(n) {
        if (n === 'si') word = '';
        if (n === 't') inText = true;
      },
      text(t) {
        if (inText) word += t;
      },
      close(n) {
        if (n === 't') inText = false;
        if (n === 'si') {
          if (shared.length >= 10000 || word.length > 600) throw Error('Strings');
          shared.push(word);
        }
      },
    });
  const rows = [];
  let row,
    cell,
    field = false;
  parseXml(zip.readFile('xl/worksheets/sheet1.xml'), {
    open(n, a) {
      if (n === 'f' || n === 'formula' || n === 'hyperlink') throw Error('Formulas are unsupported');
      if (n === 'row') {
        if (row || rows.length >= 501) throw Error('Rows');
        row = { line: Number(a.r || rows.length + 1), values: [] };
      }
      if (n === 'c') {
        if (!row || cell || !/^[A-Z]\d+$/.test(a.r) || Number(a.r.slice(1)) !== row.line)
          throw Error('Cell address');
        cell = { col: a.r.charCodeAt(0) - 65, type: a.t || 'n', value: '' };
        if (Object.hasOwn(row.values, cell.col)) throw Error('Duplicate cell');
      }
      if (cell && (n === 'v' || n === 't')) field = true;
    },
    text(t) {
      if (cell && field) {
        cell.value += t;
        if (cell.value.length > 600) throw Error('Oversized cell');
      }
    },
    close(n) {
      if (n === 't' || n === 'v') field = false;
      if (n === 'c') {
        let v = cell.value;
        if (cell.type === 's') {
          if (!/^\d+$/.test(v) || shared[Number(v)] === undefined) throw Error('Shared string');
          v = shared[Number(v)];
        } else if (!['n', 'str', 'inlineStr', 'd'].includes(cell.type)) throw Error('Cell type');
        row.values[cell.col] = v.trim();
        cell = null;
      }
      if (n === 'row') {
        if (row.values.some(Boolean)) rows.push(row);
        row = null;
      }
    },
  });
  return rows;
}
module.exports = { mime, workbook, sheetsWorkbook, readSheet, download };
