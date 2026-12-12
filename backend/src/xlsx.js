// Narrow XLSX interchange format. One RTL sheet, numeric cells and literal strings.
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
  const zip = new Zip();
  const add = (path, xml) =>
    zip.addFile(path, Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + xml));
  add(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
      mime +
      '.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="' +
      mime +
      '.worksheet+xml"/></Types>'
  );
  const rel = (kind, path) =>
    '<Relationships xmlns="' +
    relationships +
    '"><Relationship Id="rId1" Type="' +
    office +
    '/' +
    kind +
    '" Target="' +
    path +
    '"/></Relationships>';
  add('_rels/.rels', rel('officeDocument', 'xl/workbook.xml'));
  add('xl/_rels/workbook.xml.rels', rel('worksheet', 'worksheets/sheet1.xml'));
  add(
    'xl/workbook.xml',
    '<workbook xmlns="' +
      spreadsheet +
      '" xmlns:r="' +
      office +
      '"><sheets><sheet name="' +
      escapeXml(title) +
      '" sheetId="1" r:id="rId1"/></sheets></workbook>'
  );
  const cells = rows
    .map(
      (row, i) =>
        '<row r="' +
        (i + 1) +
        '">' +
        row
          .map((v, j) => {
            const ref = String.fromCharCode(65 + j) + (i + 1);
            if (v === null || v === undefined) return '';
            if (typeof v === 'number' && Number.isFinite(v)) return '<c r="' + ref + '"><v>' + v + '</v></c>';
            return (
              '<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + escapeXml(v) + '</t></is></c>'
            );
          })
          .join('') +
        '</row>'
    )
    .join('');
  add(
    'xl/worksheets/sheet1.xml',
    '<worksheet xmlns="' +
      spreadsheet +
      '"><sheetViews><sheetView workbookViewId="0" rightToLeft="1"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="26" width="22" customWidth="1"/></cols><sheetData>' +
      cells +
      '</sheetData></worksheet>'
  );
  return zip.toBuffer();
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
module.exports = { mime, workbook, readSheet, download };
