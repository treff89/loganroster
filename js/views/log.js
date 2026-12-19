// Audit log (visible to everyone) and roster versions.
import { sb, store, nameOf } from '../api.js';
import { h, errText, fmtStamp } from '../ui.js';
import { fmt } from '../lib/dates.js';

export async function logView() {
  const root = h('div');
  root.appendChild(h('h1', null, 'Log'));
  root.appendChild(h('p', { class: 'muted' }, 'Every change to leave, the roster, swaps, rules and accounts is recorded here.'));

  const pubs = store.raw.publications;
  if (pubs.length) {
    root.appendChild(h('h2', null, 'Roster versions'));
    root.appendChild(h('div', { class: 'scroll' }, h('table', { class: 't' },
      h('thead', null, h('tr', null, h('th', null, 'Version'), h('th', null, 'When'), h('th', null, 'By'), h('th', null, 'What'), h('th', null, 'Changes'))),
      h('tbody', null, pubs.map((p) => h('tr', null,
        h('td', { class: 'n' }, p.version), h('td', { style: { whiteSpace: 'nowrap' } }, fmtStamp(p.published_at)), h('td', null, p.published_by ? nameOf(p.published_by) : ''),
        h('td', null, { publish: 'First publication', update: 'Update', swap: 'Swap', admin: 'Admin correction' }[p.kind] || p.kind, p.summary ? h('div', { class: 'muted', style: { fontSize: '12px' } }, p.summary) : null),
        h('td', { style: { fontSize: '13px' } }, (p.changes || []).slice(0, 12).map((c) => h('div', null, `${fmt(c.date)}: ${c.to_name || 'unfilled'} (was ${c.from_name || 'unfilled'})`)),
          (p.changes || []).length > 12 ? h('div', { class: 'muted' }, `and ${(p.changes || []).length - 12} more`) : null)))))));
  }

  root.appendChild(h('h2', null, 'All activity'));
  const box = h('div', null, h('p', { class: 'muted' }, 'Loading...'));
  root.appendChild(box);
  const q = h('input', { type: 'text', placeholder: 'Filter (name, date, action)', style: { maxWidth: '320px' } });
  let rows = [];
  const draw = () => {
    const f = q.value.toLowerCase();
    const shown = rows.filter((r) => !f || `${r.summary} ${r.action} ${r.actor ? nameOf(r.actor) : ''}`.toLowerCase().includes(f)).slice(0, 500);
    box.replaceChildren(q, h('div', { class: 'scroll' }, h('table', { class: 't', style: { marginTop: '8px' } },
      h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'Who'), h('th', null, 'What'))),
      h('tbody', null, shown.map((r) => h('tr', null, h('td', { style: { whiteSpace: 'nowrap' } }, fmtStamp(r.at)), h('td', null, r.actor ? nameOf(r.actor) : 'System'), h('td', null, r.summary)))))));
  };
  q.oninput = draw;
  try {
    const { data, error } = await sb.from('audit').select('id, at, actor, action, summary').order('at', { ascending: false }).limit(2000);
    if (error) throw error;
    rows = data || [];
    draw();
  } catch (e) {
    box.replaceChildren(h('div', { class: 'note bad' }, errText(e)));
  }
  return root;
}
