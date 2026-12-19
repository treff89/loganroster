// Excel (.xlsx) export: Roster (one row per date), Tally, Contacts and Changes sheets.
import { zip } from './zip.js';
import { parse, fmt } from './dates.js';
import { swapText } from './roster-data.js';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  // strip characters not allowed in XML 1.0
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function colName(n) {
  let s = '';
  n++;
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

function excelDate(iso) {
  return Math.round((parse(iso) - Date.UTC(1899, 11, 30)) / 86400000);
}

// cells: string | number | {v, s (style id), date: true}
function sheetXml(rows, { widths = [], freeze = true } = {}) {
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const pane = freeze ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '';
  const body = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((c, ci) => {
    if (c == null || c === '') return '';
    const ref = `${colName(ci)}${ri + 1}`;
    const cell = typeof c === 'object' ? c : { v: c };
    const s = cell.s != null ? ` s="${cell.s}"` : (ri === 0 ? ' s="1"' : '');
    if (cell.date) return `<c r="${ref}" s="2"><v>${excelDate(cell.v)}</v></c>`;
    if (typeof cell.v === 'number') return `<c r="${ref}"${s}><v>${cell.v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${s}><is><t xml:space="preserve">${esc(cell.v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${pane}${cols}<sheetData>${body}</sheetData></worksheet>`;
}

export function buildXlsx(data) {
  const maxSlots = Math.max(1, ...data.rows.map((r) => r.ids.length));
  const head = ['Date', 'Day'];
  for (let k = 0; k < maxSlots; k++) head.push(maxSlots === 1 ? 'On call' : `On call ${k + 1}`);
  if (data.includeMobile) for (let k = 0; k < maxSlots; k++) head.push(maxSlots === 1 ? 'Mobile' : `Mobile ${k + 1}`);
  head.push('Public holiday', 'Note');
  const roster = [head];
  for (const r of data.rows) {
    const row = [{ v: r.date, date: true }, r.dow];
    for (let k = 0; k < maxSlots; k++) row.push(r.names[k] || '');
    if (data.includeMobile) for (let k = 0; k < maxSlots; k++) row.push(r.mobiles[k] || '');
    row.push(r.holiday || '', r.swap ? `Swap ${r.swap.ref}` : '');
    roster.push(row);
  }
  const tally = [['Name', 'Role', 'Weekdays', 'Weekend days', 'Weekends', 'Public holidays', 'Total', 'Fair share', 'Difference', 'Leave days', 'Swaps']];
  for (const t of data.tally.filter((x) => x.inRoster || x.total)) {
    const p = data.byId.get(t.id) || {};
    tally.push([t.name, p.role === 'pho' ? 'PHO' : 'Registrar', t.weekday, t.weekend, t.weekends, t.holiday, t.total,
      Math.round(t.target * 10) / 10, Math.round(t.diff * 10) / 10, t.leaveDays,
      t.swaps.map((w) => swapText(w, data.byId, (d) => fmt(d))).join(' ')]);
  }
  const contacts = [['Name', 'Role', 'Mobile', 'E-mail']];
  for (const p of data.rosterPeople) contacts.push([p.name, p.role === 'pho' ? 'PHO' : 'Registrar', p.mobile || '', p.email || '']);
  const info = [['Logan Hospital Orthopaedics on-call roster'], [`${fmt(data.period.start)} to ${fmt(data.period.end)}`],
    [`Version ${data.version}${data.publishedAt ? `, published ${new Date(data.publishedAt).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane' })}` : ''}`]];

  const sheets = [
    { name: 'Roster', xml: sheetXml(roster, { widths: [16, 6, ...Array(maxSlots).fill(24), ...(data.includeMobile ? Array(maxSlots).fill(14) : []), 26, 14] }) },
    { name: 'Tally', xml: sheetXml(tally, { widths: [24, 10, 10, 13, 10, 15, 8, 10, 11, 10, 60] }) },
    { name: 'Contacts', xml: sheetXml(contacts, { widths: [24, 10, 16, 34] }) },
    { name: 'About', xml: sheetXml(info, { widths: [60], freeze: false }) },
  ];

  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="ddd d mmm yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: s.xml })),
  ];
  return zip(files);
}
