// Download buttons: PDF, plain text, Excel, my calendar.
import { h, download, toast, errText } from './ui.js';
import { buildText } from './lib/export-txt.js';
import { buildXlsx } from './lib/export-xlsx.js';
import { buildPdf } from './lib/export-pdf.js';

let pdfLibPromise = null;
function loadPdfLib() {
  if (window.PDFLib) return Promise.resolve(window.PDFLib);
  if (!pdfLibPromise) {
    pdfLibPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'js/vendor/pdf-lib.min.js';
      s.onload = () => resolve(window.PDFLib);
      s.onerror = () => reject(new Error('Could not load the PDF library.'));
      document.head.appendChild(s);
    });
  }
  return pdfLibPromise;
}

const base = (data) => `Logan-Ortho-on-call-v${data.version}`;

export async function pdfBytes(data, opts) {
  return buildPdf(await loadPdfLib(), data, opts);
}

export function icsFor(data, personId) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Logan Ortho Roster//EN', 'CALSCALE:GREGORIAN'];
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  for (const r of data.rows) {
    if (!r.ids.includes(personId)) continue;
    const d = r.date.replace(/-/g, '');
    const next = new Date(Date.UTC(+r.date.slice(0, 4), +r.date.slice(5, 7) - 1, +r.date.slice(8, 10) + 1)).toISOString().slice(0, 10).replace(/-/g, '');
    lines.push('BEGIN:VEVENT', `UID:${r.date}-me@loganroster`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${next}`,
      'SUMMARY:Ortho on call', `DESCRIPTION:Roster version ${data.version}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

export function downloadButtons(data, { meId, draft } = {}) {
  const label = draft ? ' (draft)' : '';
  const wrap = h('div', { class: 'btns noprint' });
  const go = (btn, fn) => async () => {
    btn.disabled = true;
    try { await fn(); } catch (e) { toast(errText(e), true); } finally { btn.disabled = false; }
  };
  const pdf = h('button', null, `PDF${label}`);
  pdf.onclick = go(pdf, async () => download(`${base(data)}${draft ? '-draft' : ''}.pdf`, await pdfBytes(data, draft ? { note: 'DRAFT, not published' } : undefined), 'application/pdf'));
  const txt = h('button', null, 'Text');
  txt.onclick = go(txt, () => download(`${base(data)}${draft ? '-draft' : ''}.txt`, buildText(data), 'text/plain;charset=utf-8'));
  const xls = h('button', null, 'Excel');
  xls.onclick = go(xls, () => download(`${base(data)}${draft ? '-draft' : ''}.xlsx`, buildXlsx(data), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
  wrap.append(h('span', { class: 'muted' }, 'Download:'), pdf, txt, xls);
  if (meId && !draft && data.rows.some((r) => r.ids.includes(meId))) {
    const ics = h('button', null, 'My dates (.ics)');
    ics.onclick = go(ics, () => download('my-ortho-on-call.ics', icsFor(data, meId), 'text/calendar'));
    wrap.append(ics, h('a', { href: '#/account', class: 'muted', style: { fontSize: '13px' } }, 'or subscribe to a live calendar feed'));
  }
  return wrap;
}
