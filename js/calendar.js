// Month-grid calendar with optional range selection:
//   mouse / pen: press and drag across days; shift-click extends the last selection
//   touch: tap the first day, then tap the last day
import { h } from './ui.js';
import { monthsBetween, daysInMonth, monthLabel, dow, todayBrisbane } from './lib/dates.js';

const HEADS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function calendar(opts) {
  const { start, end, render, onSelect, onPick, selectable, wide, months: onlyMonths } = opts;
  const today = todayBrisbane();
  const cells = new Map();
  const root = h('div', { class: `months${wide ? ' wide' : ''}` });

  for (const ym of onlyMonths || monthsBetween(start, end)) {
    const grid = h('div', { class: 'cal', role: 'grid', 'aria-label': monthLabel(ym) });
    HEADS.forEach((d) => grid.appendChild(h('div', { class: 'dh' }, d)));
    const first = `${ym}-01`;
    const offset = (dow(first) + 6) % 7;
    for (let i = 0; i < offset; i++) grid.appendChild(h('div', { class: 'd x' }));
    const n = daysInMonth(ym);
    for (let day = 1; day <= n; day++) {
      const date = `${ym}-${String(day).padStart(2, '0')}`;
      const inside = date >= start && date <= end;
      const el = h('div', { class: 'd', 'data-date': date, role: 'gridcell' });
      if (!inside) el.classList.add('x');
      const wd = dow(date);
      if (wd === 5 || wd === 6 || wd === 0) el.classList.add('we');
      if (date < today) el.classList.add('past');
      if (date === today) el.classList.add('today');
      el.appendChild(h('span', { class: 'dn' }, String(day)));
      if (inside && render) render(date, el);
      if (inside && (selectable || onPick)) { el.classList.add('pick'); el.tabIndex = 0; }
      cells.set(date, el);
      grid.appendChild(el);
    }
    const tail = (7 - ((offset + n) % 7)) % 7;
    for (let i = 0; i < tail; i++) grid.appendChild(h('div', { class: 'd x' }));
    root.appendChild(h('div', { class: 'month' }, h('h3', null, monthLabel(ym)), grid));
  }

  // ---- selection
  let anchor = null, cur = null, dragging = false, touchAnchor = null, lastRange = null, lastMouseDown = 0;
  const allowed = (d) => d && d >= start && d <= end && (typeof selectable !== 'function' || selectable(d));
  const paint = (a, b) => {
    const [x, y] = a <= b ? [a, b] : [b, a];
    for (const [d, el] of cells) el.classList.toggle('sel', !!a && d >= x && d <= y && d >= start && d <= end);
  };
  const finish = (a, b) => {
    const [x, y] = a <= b ? [a, b] : [b, a];
    lastRange = [x, y];
    if (onSelect) onSelect(x, y);
  };
  const dateAt = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const c = el && el.closest && el.closest('.d[data-date]');
    return c ? c.getAttribute('data-date') : null;
  };

  if (selectable) {
    root.addEventListener('pointerdown', (e) => {
      const c = e.target.closest('.d[data-date]');
      if (!c) return;
      const d = c.getAttribute('data-date');
      if (!allowed(d)) return;
      if (e.pointerType === 'touch') return; // handled on click (tap-tap)
      lastMouseDown = Date.now();
      e.preventDefault();
      if (e.shiftKey && lastRange) {
        const a = d < lastRange[0] ? lastRange[1] : lastRange[0];
        paint(a, d); finish(a, d); return;
      }
      anchor = d; cur = d; dragging = true;
      paint(anchor, cur);
    });
    window.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const d = dateAt(e);
      if (d && d !== cur && d >= start && d <= end) { cur = d; paint(anchor, cur); }
    });
    window.addEventListener('pointerup', () => {
      if (!dragging) return;
      dragging = false;
      finish(anchor, cur);
    });
    root.addEventListener('click', (e) => {
      // mouse and pen are handled by pointerdown/up; taps and keyboard land here
      if (Date.now() - lastMouseDown < 800) return;
      const c = e.target.closest('.d[data-date]');
      if (!c) return;
      const d = c.getAttribute('data-date');
      if (!allowed(d)) return;
      if (!touchAnchor) { touchAnchor = d; paint(d, d); finish(d, d); }
      else { const a = touchAnchor; touchAnchor = null; paint(a, d); finish(a, d); }
    });
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const c = e.target.closest('.d[data-date]');
      if (!c) return;
      e.preventDefault();
      c.click();
    });
  } else if (onPick) {
    root.addEventListener('click', (e) => {
      const c = e.target.closest('.d[data-date]');
      if (!c) return;
      const d = c.getAttribute('data-date');
      if (d >= start && d <= end) onPick(d, c);
    });
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const c = e.target.closest('.d[data-date]');
      if (c) { e.preventDefault(); c.click(); }
    });
  }

  return {
    el: root,
    cells,
    clearSelection() { anchor = null; touchAnchor = null; lastRange = null; paint(null, null); },
    select(a, b) { paint(a, b); lastRange = [a, b]; },
  };
}
