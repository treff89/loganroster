// Roster page: the published roster as a calendar or list, leave shown alongside, and the tally.
import { store } from '../api.js';
import { h, set, modal } from '../ui.js';
import { calendar } from '../calendar.js';
import { fmt, fmtRange, todayBrisbane } from '../lib/dates.js';
import { personName } from '../lib/roster-data.js';
import { tallyTable } from './tally.js';
import { downloadButtons } from '../exports.js';
import { fmtStamp } from '../ui.js';

export function leaveByDate(leave, people, statuses = ['approved', 'pending', 'ballot']) {
  const by = new Map();
  const byId = new Map(people.map((p) => [p.id, p]));
  for (const l of leave) {
    if (!statuses.includes(l.status)) continue;
    const p = byId.get(l.person_id);
    if (!p || p.in_roster === false) continue;
    for (let d = l.start_date; d <= l.end_date;) {
      (by.get(d) || by.set(d, []).get(d)).push({ person: p, leave: l });
      const [y, m, dd] = d.split('-').map(Number);
      d = new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10);
    }
  }
  return by;
}

// Name in a calendar cell: first name (plus surname letters when first names clash).
export function shortName(p) {
  return (store.data && store.data.labels && store.data.labels.get(p.id)) || `${p.first_name.slice(0, 1)}. ${p.surname}`;
}

export async function rosterView() {
  const data = store.data;
  const s = store.raw.settings;
  const me = store.me;
  const published = s.published_version > 0;
  const today = todayBrisbane();
  const offBy = leaveByDate(store.raw.leave, data.people);
  let mode = localStorage.getItem('roster-mode') || 'calendar';
  let onlyMe = localStorage.getItem('roster-onlyme') === '1';
  let focus = null; // person highlighted from the colour key

  const root = h('div');
  root.appendChild(h('h1', null, 'On-call roster'));
  root.appendChild(h('p', null, `${data.dept}, registrars and PHOs. ${fmtRange(data.period.start, data.period.end)}.`));

  if (!published) {
    root.appendChild(h('div', { class: 'note accent' }, 'The roster has not been published yet. Book the days you are unavailable on the Leave page; the roster will be drafted from them. Everyone\'s booked leave is shown below.'));
  } else {
    const last = store.raw.publications[0];
    root.appendChild(h('p', { class: 'muted' }, `Version ${s.published_version}, last changed ${fmtStamp(s.published_at)}${last && last.summary ? ` (${last.summary})` : ''}.`));
    const mine = data.rows.filter((r) => r.date >= today && r.ids.includes(me.id));
    if (mine.length) {
      root.appendChild(h('div', { class: 'note' }, h('b', null, 'Your next on-call: '),
        mine.slice(0, 6).map((r, i) => [i ? ', ' : '', h('a', { href: '#', class: 'quiet', onclick: (e) => { e.preventDefault(); showDay(r.date); } }, fmt(r.date))]),
        mine.length > 6 ? `, and ${mine.length - 6} more.` : '.'));
    }
    root.appendChild(downloadButtons(data, { meId: me.id }));
  }

  const controls = h('div', { class: 'btns noprint' });
  const body = h('div');
  const draw = () => {
    set(body, mode === 'list' ? listView() : calView());
    set(controls, 
      h('label', { class: 'inline' }, h('input', { type: 'radio', name: 'mode', checked: mode === 'calendar', onchange: () => { mode = 'calendar'; localStorage.setItem('roster-mode', mode); draw(); } }), 'Calendar'),
      h('label', { class: 'inline' }, h('input', { type: 'radio', name: 'mode', checked: mode === 'list', onchange: () => { mode = 'list'; localStorage.setItem('roster-mode', mode); draw(); } }), 'List'),
      h('label', { class: 'inline' }, h('input', { type: 'checkbox', checked: onlyMe, onchange: (e) => { onlyMe = e.target.checked; localStorage.setItem('roster-onlyme', onlyMe ? '1' : '0'); draw(); } }), 'Only my days'),
    );
  };

  // Scroll the calendar to a day and flash it.
  function showDay(date) {
    if (mode !== 'calendar' || onlyMe) { mode = 'calendar'; onlyMe = false; draw(); }
    const el = body.querySelector(`.d[data-date="${date}"]`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }

  // Day details: who is on call (with a tap-to-call number), holiday, swap, who is off.
  function dayDetails(date) {
    const row = data.rows.find((r) => r.date === date);
    if (!row) return;
    const off = offBy.get(date) || [];
    modal(fmt(date), (close) => h('div', { class: 'daybox' },
      row.holiday ? h('p', { class: 'ph-name' }, row.holiday) : null,
      published ? h('div', null, row.ids.map((id, i) => {
        const p = data.byId.get(id);
        return h('div', { class: 'who-row', style: id ? { '--pc': data.colours.get(id) } : null },
          h('b', null, p ? personName(p) : 'Unfilled'), id === me.id ? h('span', { class: 'muted' }, ' (you)') : null,
          row.mobiles[i] ? h('div', null, h('a', { href: `tel:${row.mobiles[i].replace(/\s/g, '')}` }, row.mobiles[i])) : null);
      })) : h('p', { class: 'muted' }, 'Not published yet.'),
      row.swap ? h('p', { class: 'muted' }, `Changed by swap ${row.swap.ref}.`) : null,
      off.length ? h('p', null, h('b', null, 'Off: '), off.map((o) => personName(o.person) + (o.leave.status !== 'approved' ? ` (${o.leave.status === 'ballot' ? 'requested' : 'awaiting admin'})` : '')).join(', ')) : null,
      h('div', { class: 'btns' },
        published && row.date >= today ? h('a', { class: 'btn', href: '#/swaps', onclick: () => close() }, row.ids.includes(me.id) ? 'Swap this day' : 'Arrange a swap') : null,
        h('button', { onclick: () => close() }, 'Close'))));
  }

  const calView = () => {
    const cal = calendar({
      start: data.period.start, end: data.period.end,
      onPick: (d) => dayDetails(d),
      render: (date, el) => {
        const row = data.rows.find((r) => r.date === date);
        if (row.holiday) { el.classList.add('ph'); el.appendChild(h('span', { class: 'phn' }, row.holiday.replace(' (observed)', ''))); }
        const mine = row.ids.includes(me.id);
        if (mine) el.classList.add('mine');
        if (focus && !row.ids.includes(focus)) el.classList.add('dim');
        if (published && (!onlyMe || mine)) {
          row.ids.forEach((id, k) => {
            const p = data.byId.get(id);
            el.appendChild(h('div', { class: `oc${id ? ' pc' : ' none'}${id === me.id ? ' mine' : ''}`, style: id ? { '--pc': data.colours.get(id) } : null }, p ? data.labels.get(id) : 'Unfilled', row.swap ? h('span', { class: 'sw', title: `Swap ${row.swap.ref}` }, ' *') : null));
          });
        }
        const off = (offBy.get(date) || []).filter((o) => !onlyMe || o.person.id === me.id);
        if (off.length) {
          el.appendChild(h('div', { class: 'off' }, 'Off: ', off.map((o, i) => [i ? ', ' : '', o.person.id === me.id ? h('b', null, 'you') : shortName(o.person), o.leave.status !== 'approved' ? '?' : ''])));
        }
        el.title = [fmt(date), row.holiday, published ? `On call: ${row.names.join(', ')}` : null,
          off.length ? `Off: ${off.map((o) => personName(o.person) + (o.leave.status !== 'approved' ? ` (${o.leave.status === 'ballot' ? 'requested' : 'awaiting admin'})` : '')).join(', ')}` : null].filter(Boolean).join('\n');
      },
    });
    const key = published ? h('div', { class: 'pkey noprint' }, h('span', { class: 'muted' }, 'Highlight:'),
      data.rosterPeople.filter((p) => data.rows.some((r) => r.ids.includes(p.id))).map((p) => h('button', {
        class: `pchip${focus === p.id ? ' on' : ''}`, style: { '--pc': data.colours.get(p.id) }, 'aria-pressed': focus === p.id ? 'true' : 'false',
        onclick: () => { focus = focus === p.id ? null : p.id; draw(); },
      }, personName(p))),
      focus ? h('button', { class: 'small', onclick: () => { focus = null; draw(); } }, 'Show everyone') : null) : null;
    return h('div', null,
      key,
      h('div', { class: 'legend' },
        h('span', null, h('i', { style: { background: 'var(--shade)' } }), 'Friday to Sunday and public holidays'),
        h('span', null, h('i', { style: { boxShadow: 'inset 0 0 0 2px var(--ink)' } }), 'Your on-call'),
        h('span', null, 'Off: people on leave (? = not yet approved)'),
        published ? h('span', null, '* changed by a swap') : null),
      cal.el);
  };

  const listView = () => {
    const rows = data.rows.filter((r) => !onlyMe || r.ids.includes(me.id) || (offBy.get(r.date) || []).some((o) => o.person.id === me.id));
    return h('div', { class: 'scroll' }, h('table', { class: 't' },
      h('thead', null, h('tr', null, h('th', null, 'Date'), published ? h('th', null, 'On call') : null, published ? h('th', null, 'Mobile') : null, h('th', null, 'Public holiday'), h('th', null, 'Off'))),
      h('tbody', null, rows.map((r) => h('tr', { class: r.ids.includes(me.id) ? 'me' : '', style: r.date < today ? { color: 'var(--muted)' } : null },
        h('td', { style: { whiteSpace: 'nowrap' } }, fmt(r.date)),
        published ? h('td', null, r.ids.map((id, i) => [i ? ', ' : '', id ? h('span', { class: 'pdot', style: { '--pc': data.colours.get(id) } }, r.names[i]) : 'Unfilled']), r.swap ? h('span', { class: 'sw', title: `Swap ${r.swap.ref}` }, ' *') : null) : null,
        published ? h('td', null, r.mobiles.filter(Boolean).map((m, i) => [i ? ', ' : '', h('a', { href: `tel:${m.replace(/\s/g, '')}` }, m)])) : null,
        h('td', null, r.holiday || ''),
        h('td', { class: 'muted' }, (offBy.get(r.date) || []).map((o) => personName(o.person) + (o.leave.status !== 'approved' ? '?' : '')).join(', ')))))));
  };

  root.appendChild(controls);
  root.appendChild(body);
  draw();

  if (published) {
    root.appendChild(h('h2', null, 'Tally'));
    root.appendChild(tallyTable(data, { meId: me.id }));
  }
  return root;
}
