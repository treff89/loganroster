// PDF export using pdf-lib (passed in, so the same code runs in the browser and in Deno).
// Pages: one calendar page per month (A4 landscape), a by-date list, then tally and contacts.
import { monthsBetween, daysInMonth, monthLabel, dow, fmt, fmtRange } from './dates.js';
import { swapText } from './roster-data.js';

const INK = [0.07, 0.07, 0.07];
const GREY = [0.42, 0.42, 0.42];
const RULE = [0.75, 0.75, 0.75];
const SHADE = [0.94, 0.94, 0.94];
const ACCENT = [0.478, 0.122, 0.239]; // QLD maroon

function safe(s) {
  return String(s == null ? '' : s)
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '?');
}

export async function buildPdf(PDFLib, data, opts = {}) {
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const doc = await PDFDocument.create();
  doc.setTitle(`${data.dept} on-call roster v${data.version}`);
  doc.setAuthor(data.dept);
  doc.setCreator('Logan Ortho Roster');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const col = (c) => rgb(c[0], c[1], c[2]);
  const hex = (x) => [1, 3, 5].map((k) => parseInt(x.slice(k, k + 2), 16) / 255);
  const published = data.publishedAt
    ? new Date(data.publishedAt).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane', dateStyle: 'medium', timeStyle: 'short' })
    : 'draft, not published';
  const footer = `Version ${data.version} (${published})${opts.note ? `. ${opts.note}` : ''}`;

  const text = (page, s, x, y, size, f = font, c = INK) => page.drawText(safe(s), { x, y, size, font: f, color: col(c) });
  const fit = (s, f, size, maxW) => {
    s = safe(s);
    if (f.widthOfTextAtSize(s, size) <= maxW) return s;
    while (s.length > 1 && f.widthOfTextAtSize(s + '.', size) > maxW) s = s.slice(0, -1);
    return s + '.';
  };
  const line = (page, x1, y1, x2, y2, c = RULE, w = 0.6) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: w, color: col(c) });
  const rect = (page, x, y, w, h, c) => page.drawRectangle({ x, y, width: w, height: h, color: col(c) });

  const byDate = new Map(data.rows.map((r) => [r.date, r]));

  // ---- month calendar pages
  for (const ym of monthsBetween(data.period.start, data.period.end)) {
    const page = doc.addPage([842, 595]);
    const M = 32;
    text(page, `${data.dept} on-call roster`, M, 595 - 40, 10, font, GREY);
    text(page, monthLabel(ym), M, 595 - 62, 20, bold);
    const ft = fit(footer, font, 8, 600);
    text(page, ft, 842 - M - font.widthOfTextAtSize(ft, 8), 595 - 40, 8, font, GREY);
    const top = 595 - 80, gridW = 842 - 2 * M, cw = gridW / 7;
    const heads = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    heads.forEach((h, i) => text(page, h, M + i * cw + 4, top - 12, 9, bold, GREY));
    const first = `${ym}-01`;
    const offset = (dow(first) + 6) % 7; // Monday = 0
    const nDays = daysInMonth(ym);
    const weeks = Math.ceil((offset + nDays) / 7);
    const gridTop = top - 18, gridBottom = 40;
    const ch = (gridTop - gridBottom) / weeks;
    for (let k = 0; k < weeks * 7; k++) {
      const r = Math.floor(k / 7), c = k % 7;
      const x = M + c * cw, y = gridTop - (r + 1) * ch;
      const day = k - offset + 1;
      if (day < 1 || day > nDays) { rect(page, x, y, cw, ch, [0.975, 0.975, 0.975]); continue; }
      const date = `${ym}-${String(day).padStart(2, '0')}`;
      const row = byDate.get(date);
      if (!row) { rect(page, x, y, cw, ch, [0.975, 0.975, 0.975]); text(page, String(day), x + 4, y + ch - 12, 9, font, RULE); continue; }
      if (c >= 4 || row.holiday) rect(page, x, y, cw, ch, SHADE);
      text(page, String(day), x + 4, y + ch - 12, 9, bold, GREY);
      if (row.holiday) text(page, fit(row.holiday, font, 7, cw - 24), x + 20, y + ch - 12, 7, font, ACCENT);
      const names = row.names.length ? row.names : ['Unfilled'];
      const size = names.length > 1 ? 9.5 : 11;
      names.forEach((n, i) => {
        const label = n + (row.swap ? ' *' : '');
        const ny = y + ch - 30 - i * (size + 3);
        const withMobile = data.includeMobile && row.mobiles[i] && ch > 52;
        const pc = data.colours && row.ids[i] ? data.colours.get(row.ids[i]) : null;
        // Person colour: a bar beside the name (and mobile), as on the website.
        if (pc) rect(page, x + 3, (withMobile ? ny - 13 : ny - 3), 3, (withMobile ? 13 : 0) + size + 3, hex(pc));
        const tx = pc ? x + 9 : x + 4;
        text(page, fit(label, bold, size, cw - (tx - x) - 4), tx, ny, size, bold, n === 'Unfilled' ? ACCENT : INK);
        if (withMobile) text(page, fit(row.mobiles[i], font, 8, cw - (tx - x) - 4), tx, y + ch - 41 - i * (size + 3), 8, font, GREY);
      });
    }
    for (let r = 0; r <= weeks; r++) line(page, M, gridTop - r * ch, M + gridW, gridTop - r * ch);
    for (let c = 0; c <= 7; c++) line(page, M + c * cw, gridTop, M + c * cw, gridBottom);
    text(page, '* changed by a swap (details on the last page).  Shaded: Friday to Sunday and public holidays.', M, 24, 8, font, GREY);
  }

  // ---- list pages (A4 portrait, two columns)
  {
    const W = 595, H = 842, M = 36;
    const rowH = 12.2;
    const colW = (W - 2 * M - 16) / 2;
    const perCol = Math.floor((H - 2 * M - 40) / rowH);
    let page = null, colIdx = 0, rowIdx = 0;
    const newPage = () => {
      page = doc.addPage([W, H]);
      text(page, `${data.dept} on-call roster: by date`, M, H - M - 4, 12, bold);
      text(page, fit(`${fmtRange(data.period.start, data.period.end)}. ${footer}`, font, 8, W - 2 * M), M, H - M - 18, 8, font, GREY);
      colIdx = 0; rowIdx = 0;
    };
    newPage();
    let lastMonth = '';
    for (const r of data.rows) {
      if (rowIdx >= perCol) { colIdx++; rowIdx = 0; if (colIdx > 1) newPage(); }
      const x = M + colIdx * (colW + 16);
      const y = H - M - 40 - rowIdx * rowH;
      const m = r.date.slice(0, 7);
      if (m !== lastMonth && rowIdx > 0) line(page, x, y + rowH - 2.5, x + colW, y + rowH - 2.5, RULE, 0.8);
      lastMonth = m;
      if (r.holiday || ['Fri', 'Sat', 'Sun'].includes(r.dow)) rect(page, x, y - 3, colW, rowH, SHADE);
      text(page, fmt(r.date), x + 2, y, 8, font, INK);
      const who = (r.names.join(' / ') || 'Unfilled') + (r.swap ? ' *' : '');
      const mob = data.includeMobile ? r.mobiles.filter(Boolean).join(' / ') : '';
      const holW = 52, mobW = data.includeMobile ? 64 : 0;
      text(page, fit(who, bold, 8, colW - 72 - holW - mobW - 4), x + 72, y, 8, bold, INK);
      if (mob) text(page, fit(mob, font, 7.5, mobW - 2), x + colW - holW - mobW, y, 7.5, font, GREY);
      if (r.holiday) text(page, fit(r.holiday.replace(' (observed)', ''), font, 7, holW - 2), x + colW - holW, y, 7, font, ACCENT);
      rowIdx++;
    }
  }

  // ---- tally, swaps and contacts
  {
    const W = 595, H = 842, M = 36;
    let page = doc.addPage([W, H]);
    let y = H - M - 4;
    text(page, 'On-call tally', M, y, 14, bold);
    y -= 14;
    text(page, fit(`${fmtRange(data.period.start, data.period.end)}. ${footer}`, font, 8, W - 2 * M), M, y, 8, font, GREY);
    y -= 22;
    const cols = [
      ['Name', 0, 'l'], ['Weekdays', 175, 'r'], ['Weekend days', 245, 'r'], ['Weekends', 300, 'r'],
      ['Public hol.', 360, 'r'], ['Total', 400, 'r'], ['Fair share', 455, 'r'], ['Leave days', 515, 'r'],
    ];
    const cell = (s, c, f = font, size = 9, colr = INK) => {
      const [, x, al] = c;
      const t = safe(s);
      const xx = al === 'r' ? M + x - f.widthOfTextAtSize(t, size) : M + x;
      text(page, t, xx, y, size, f, colr);
    };
    cols.forEach((c) => cell(c[0], c, bold, 8.5, GREY));
    y -= 6; line(page, M, y, W - M, y, INK, 0.8); y -= 13;
    const rows = data.tally.filter((t) => t.inRoster || t.total);
    for (const t of rows) {
      cell(fit(t.name + (t.swaps.length ? ' *' : ''), font, 9, 160), cols[0]);
      cell(t.weekday, cols[1]); cell(t.weekend, cols[2]); cell(t.weekends, cols[3]); cell(t.holiday, cols[4]);
      cell(t.total, cols[5], bold); cell(t.target.toFixed(1), cols[6], font, 9, GREY); cell(t.leaveDays, cols[7], font, 9, GREY);
      y -= 4; line(page, M, y, W - M, y); y -= 12;
    }
    y -= 2;
    const note = 'Weekdays are Monday to Thursday; weekend days are Friday to Sunday. Public holidays are counted only in their own column. Fair share is pro-rata for FTE and dates on the roster.';
    for (const ln of wrap(note, font, 8, W - 2 * M)) { text(page, ln, M, y, 8, font, GREY); y -= 11; }

    if (data.swaps.length) {
      y -= 14;
      text(page, 'Swaps', M, y, 12, bold); y -= 16;
      for (const sw of data.swaps) {
        const when = sw.responded_at ? ` Approved ${new Date(sw.responded_at).toLocaleDateString('en-AU', { timeZone: 'Australia/Brisbane', day: 'numeric', month: 'short', year: 'numeric' })}.` : '';
        for (const ln of wrap(`* ${swapText(sw, data.byId, (d) => fmt(d))}${when}`, font, 8.5, W - 2 * M)) {
          if (y < M + 20) { page = doc.addPage([W, H]); y = H - M - 4; }
          text(page, ln, M, y, 8.5); y -= 11.5;
        }
      }
    }

    y -= 16;
    if (y < M + 60) { page = doc.addPage([W, H]); y = H - M - 4; }
    text(page, 'Contacts', M, y, 12, bold); y -= 16;
    for (const p of data.rosterPeople) {
      if (y < M + 10) { page = doc.addPage([W, H]); y = H - M - 4; }
      text(page, fit(p.name, font, 9, 170), M, y, 9);
      text(page, p.role === 'pho' ? 'PHO' : 'Registrar', M + 175, y, 9, font, GREY);
      if (data.includeMobile) text(page, p.mobile || '', M + 240, y, 9);
      text(page, fit(p.email || '', font, 9, 220), M + 330, y, 9, font, GREY);
      y -= 13;
    }
  }

  const pages = doc.getPages();
  pages.forEach((pg, i) => {
    const { width } = pg.getSize();
    const s = `Page ${i + 1} of ${pages.length}`;
    pg.drawText(s, { x: width - 36 - font.widthOfTextAtSize(s, 7.5), y: 14, size: 7.5, font, color: col(GREY) });
  });
  return await doc.save();
}

function wrap(s, f, size, maxW) {
  const words = safe(s).split(/\s+/);
  const out = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (f.widthOfTextAtSize(t, size) > maxW && cur) { out.push(cur); cur = w; } else cur = t;
  }
  if (cur) out.push(cur);
  return out;
}
