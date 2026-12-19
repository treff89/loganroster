// Leave page: click and drag on the calendar to book days off. Days already at the limit of
// people off are shaded and flagged while you select (first come, first served), unless a
// requests window is open, when clashes are settled by the rotating priority list.
import { store, rpc, isAdmin, loadAll } from '../api.js';
import { h, set, toast, errText, confirmBox, fmtStamp } from '../ui.js';
import { calendar } from '../calendar.js';
import { fmt, fmtRange, diffDays, todayBrisbane, range } from '../lib/dates.js';
import { personName } from '../lib/roster-data.js';
import { leaveByDate, shortName } from './roster.js';

export const LEAVE_KINDS = ['Annual leave', 'Conference or course', 'Exam or study leave', 'Professional development', 'Parental leave', 'Unavailable (other)'];

function maxOff() {
  const r = store.raw.rules.find((x) => x.type === 'max_off' && x.enabled);
  return r ? Number(r.params.max) : Infinity;
}

function windowState(s) {
  const now = Date.now();
  const opens = s.leave_opens_at ? Date.parse(s.leave_opens_at) : null;
  const closes = s.ballot_closes_at ? Date.parse(s.ballot_closes_at) : null;
  if (opens && now < opens) return 'before';
  if (closes && !s.ballot_resolved_at && now < closes && (!opens || now >= opens)) return 'window';
  if (closes && !s.ballot_resolved_at && now >= closes) return 'settling';
  return 'open';
}

export function priorityList() {
  const s = store.raw.settings;
  const people = store.data.people.filter((p) => p.in_roster !== false && p.status !== 'inactive' && p.status !== 'pending');
  const order = (s.priority_order || []).filter((id) => people.some((p) => p.id === id));
  const rest = people.filter((p) => !order.includes(p.id)).sort((a, b) => a.surname.localeCompare(b.surname));
  return [...order.map((id) => people.find((p) => p.id === id)), ...rest];
}

export async function leaveView({ refresh }) {
  const s = store.raw.settings;
  const me = store.me;
  const admin = isAdmin();
  const today = todayBrisbane();
  const cap = maxOff();
  const ws = windowState(s);
  let forId = me.id;

  const root = h('div');
  root.appendChild(h('h1', null, 'Leave and days off'));

  const rulesText = [];
  if (ws === 'before') {
    rulesText.push(h('div', { class: 'note warn' }, `Leave requests open on ${fmtStamp(s.leave_opens_at)}.`,
      s.ballot_closes_at ? ` Everything requested from then until ${fmtStamp(s.ballot_closes_at)} is treated as arriving at the same time; where more than ${cap} people ask for the same day, the priority list below decides, and each person who wins a clash moves to the bottom. After that, first come, first served.` : ''));
  } else if (ws === 'window') {
    rulesText.push(h('div', { class: 'note accent' }, `The requests window is open until ${fmtStamp(s.ballot_closes_at)}. Requests made now are treated as simultaneous, so there is no need to rush. Where more than ${cap} people ask for the same day, the priority list decides when the window closes; each winner of a clash moves to the bottom of the list. Requests that lose a clash are declined in full, and you will be e-mailed either way.`));
  } else if (ws === 'settling') {
    rulesText.push(h('div', { class: 'note warn' }, 'The requests window has closed and clashes are being settled. Results will be e-mailed shortly.'));
  } else {
    rulesText.push(h('p', null, `Drag across the calendar (or tap the first and last day) to choose days off. At most ${cap === Infinity ? 'any number of' : cap} people can be off on the same day: first come, first served. Shaded days are already full.`));
  }
  root.append(...rulesText);
  if (s.leave_opens_at || s.ballot_closes_at) {
    const pl = priorityList();
    root.appendChild(h('details', null, h('summary', null, 'Priority list for clashes'),
      h('ol', null, pl.map((p) => h('li', { style: p.id === me.id ? { fontWeight: 600 } : null }, personName(p)))),
      h('p', { class: 'muted' }, 'The list rotates: whoever wins a clash goes to the bottom, and the order carries into the next term.')));
  }

  // Admin: book for someone else
  const forSel = admin ? h('select', { onchange: (e) => { forId = e.target.value; drawCal(); set(panel); } },
    store.data.people.filter((p) => p.in_roster !== false && p.status !== 'inactive').map((p) => h('option', { value: p.id, selected: p.id === me.id }, personName(p)))) : null;
  if (admin) root.appendChild(h('div', { class: 'btns' }, h('span', null, 'Booking for:'), forSel, h('small', { class: 'muted' }, 'Admin: you can book for anyone, in the past, and over the limit.')));

  const panel = h('div', { class: 'panel sticky hidden', 'aria-live': 'polite' });
  const calWrap = h('div');
  root.append(panel, calWrap);

  const othersOff = (date, who) => (leaveByDate(store.raw.leave, store.data.people).get(date) || []).filter((o) => o.person.id !== who);

  let cal = null;
  function drawCal() {
    const offBy = leaveByDate(store.raw.leave, store.data.people);
    cal = calendar({
      start: store.data.period.start, end: store.data.period.end,
      selectable: (d) => admin || d >= today,
      onSelect: (a, b) => showPanel(a, b),
      render: (date, el) => {
        const row = store.data.rows.find((r) => r.date === date);
        if (row.holiday) { el.classList.add('ph'); el.appendChild(h('span', { class: 'phn' }, row.holiday.replace(' (observed)', ''))); }
        const off = offBy.get(date) || [];
        const others = off.filter((o) => o.person.id !== forId);
        if (others.length >= cap) el.classList.add('full');
        const mineOff = off.find((o) => o.person.id === forId);
        if (mineOff) el.classList.add('mine');
        if (s.published_version > 0 && row.ids.includes(forId)) el.appendChild(h('div', { class: 'oc pc', style: { '--pc': store.data.colours.get(forId) } }, 'On call'));
        if (off.length) el.appendChild(h('div', { class: 'off' }, off.map((o, i) => [i ? ', ' : '', o.person.id === forId ? h('b', null, forId === me.id ? 'You' : shortName(o.person)) : shortName(o.person), o.leave.status !== 'approved' ? '?' : ''])));
        el.title = [fmt(date), off.length ? `Off: ${off.map((o) => personName(o.person)).join(', ')}` : 'Nobody off', others.length >= cap ? 'Full' : null].filter(Boolean).join('\n');
      },
    });
    set(calWrap, h('div', { class: 'legend' },
      h('span', null, h('i', { style: { background: 'repeating-linear-gradient(135deg, #fff 0 4px, #f0c9c9 4px 6px)' } }), `Full (${cap} off)`),
      h('span', null, h('i', { style: { boxShadow: 'inset 3px 0 0 var(--accent)' } }), forId === me.id ? 'Your leave' : 'Their leave'),
      h('span', null, '? = requested, not yet approved')), cal.el);
  }

  function showPanel(a, b) {
    panel.classList.remove('hidden');
    const days = range(a, b);
    const who = store.data.byId.get(forId);
    const full = days.map((d) => ({ d, others: othersOff(d, forId) })).filter((x) => x.others.length >= cap);
    const mineOverlap = store.raw.leave.filter((l) => l.person_id === forId && ['approved', 'pending', 'ballot'].includes(l.status) && l.start_date <= b && l.end_date >= a);
    const oncall = s.published_version > 0 ? days.filter((d) => d >= today && (store.data.assign[d] || []).includes(forId)) : [];
    const kind = h('select', null, LEAVE_KINDS.map((k) => h('option', null, k)));
    const note = h('input', { type: 'text', placeholder: 'Optional note (visible to everyone)', maxlength: 200 });
    const msgs = [];
    if (mineOverlap.length) msgs.push(h('div', { class: 'note bad' }, `${forId === me.id ? 'You already have' : `${personName(who)} already has`} leave booked in these dates (${mineOverlap.map((l) => fmtRange(l.start_date, l.end_date)).join(', ')}). Cancel it first to change it.`));
    if (full.length) {
      msgs.push(h('div', { class: ws === 'window' ? 'note warn' : 'note bad' },
        h('b', null, ws === 'window' ? `Clash on ${full.length} day${full.length === 1 ? '' : 's'}: ` : `Already full on ${full.length} day${full.length === 1 ? '' : 's'}: `),
        h('ul', { style: { margin: '4px 0 0', paddingLeft: '18px' } }, full.slice(0, 8).map((x) => h('li', null, `${fmt(x.d)}: ${x.others.map((o) => personName(o.person) + (o.leave.status === 'ballot' ? ' (requested)' : '')).join(', ')}`)),
          full.length > 8 ? h('li', null, `and ${full.length - 8} more`) : null),
        ws === 'window' ? h('div', null, 'You can still request these days; the priority list will decide when the window closes.') : h('div', null, 'Those people booked first. You can choose other days, or ask the admin for an exception.')));
    }
    if (oncall.length) msgs.push(h('div', { class: 'note warn' }, `${forId === me.id ? 'You are' : `${personName(who)} is`} on call on ${oncall.map((d) => fmt(d)).join(', ')}. Arrange a swap for those days first, or the request goes to the admin.`));
    const blocked = mineOverlap.length > 0 || ws === 'before' && !admin;
    const needsException = !blocked && ws !== 'window' && (full.length > 0 || oncall.length > 0);
    const book = h('button', { class: 'primary', disabled: blocked || needsException }, ws === 'window' ? 'Request these days' : 'Book these days off');
    const ask = needsException && !admin ? h('button', null, 'Ask the admin for an exception') : null;
    const override = needsException && admin ? h('button', { class: 'danger' }, 'Book anyway (admin override)') : null;
    const submit = (force) => async (e) => {
      const btn = e.target;
      btn.disabled = true;
      try {
        const res = await rpc('book_leave', { p_start: a, p_end: b, p_kind: kind.value, p_note: note.value || null, p_person: forId === me.id ? null : forId, p_force: force });
        if (!res.ok) {
          if (res.error) toast(res.error, true);
          else { toast('Someone booked those days just before you. The calendar has been refreshed.', true); }
          await loadAll();
          drawCal(); showPanel(a, b);
          return;
        }
        toast(res.status === 'pending' ? 'Request sent to the admin.' : res.status === 'ballot' ? 'Requested. You will be e-mailed when the window closes.' : 'Leave booked.');
        await refresh();
      } catch (err) {
        toast(errText(err), true);
      } finally { btn.disabled = false; }
    };
    book.onclick = submit(false);
    if (ask) ask.onclick = submit(true);
    if (override) override.onclick = submit(true);
    set(panel, 
      h('div', { class: 'btns', style: { marginTop: 0, justifyContent: 'space-between' } },
        h('b', null, `${fmtRange(a, b)} (${diffDays(a, b) + 1} day${a === b ? '' : 's'})${forId !== me.id ? ` for ${personName(who)}` : ''}`),
        h('button', { class: 'small', onclick: () => { panel.classList.add('hidden'); cal.clearSelection(); } }, 'Clear')),
      ...msgs,
      h('div', { class: 'row', style: { marginTop: '8px' } }, h('label', null, h('span', null, 'Type'), kind), h('label', { style: { flex: '2 1 240px' } }, h('span', null, 'Note'), note)),
      h('div', { class: 'btns' }, book, ask, override));
  }

  drawCal();

  // Lists
  const mine = store.raw.leave.filter((l) => l.person_id === me.id).sort((x, y) => x.start_date.localeCompare(y.start_date));
  const statusTag = (l) => {
    const t = { approved: ['good', 'Approved'], pending: ['warn', 'Awaiting admin'], declined: ['bad', 'Declined'], ballot: ['warn', 'Requested (window)'] }[l.status] || ['', l.status];
    return h('span', { class: `tag ${t[0]}`, title: l.decision_note || '' }, t[1]);
  };
  const cancelBtn = (l) => (admin || (l.person_id === me.id && l.end_date >= today)) ? h('button', { class: 'small', onclick: async () => {
    if (!(await confirmBox('Cancel leave', `Cancel ${l.kind.toLowerCase()} ${fmtRange(l.start_date, l.end_date)}${l.person_id !== me.id ? ` for ${personName(store.data.byId.get(l.person_id))}` : ''}?`, 'Cancel leave', true))) return;
    try { await rpc('cancel_leave', { p_id: l.id }); toast('Leave cancelled.'); await refresh(); } catch (e) { toast(errText(e), true); }
  } }, l.status === 'declined' ? 'Remove' : 'Cancel') : null;

  root.appendChild(h('h2', null, 'Your leave'));
  root.appendChild(mine.length ? h('div', { class: 'scroll' }, h('table', { class: 't' },
    h('thead', null, h('tr', null, h('th', null, 'Dates'), h('th', null, 'Days'), h('th', null, 'Type'), h('th', null, 'Status'), h('th', null, 'Note'), h('th', null, ''))),
    h('tbody', null, mine.map((l) => h('tr', null, h('td', null, fmtRange(l.start_date, l.end_date)), h('td', { class: 'n' }, diffDays(l.start_date, l.end_date) + 1),
      h('td', null, l.kind), h('td', null, statusTag(l), l.decision_note ? h('div', { class: 'muted', style: { fontSize: '12px' } }, l.decision_note) : null), h('td', null, l.note || ''), h('td', null, cancelBtn(l))))))) : h('p', { class: 'muted' }, 'None booked.'));

  const upcoming = store.raw.leave.filter((l) => l.end_date >= today && l.status !== 'declined').sort((x, y) => x.start_date.localeCompare(y.start_date));
  root.appendChild(h('h2', null, 'Everyone\'s upcoming leave'));
  root.appendChild(upcoming.length ? h('div', { class: 'scroll' }, h('table', { class: 't' },
    h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Dates'), h('th', null, 'Days'), h('th', null, 'Type'), h('th', null, 'Status'), h('th', null, 'Booked'), admin ? h('th', null, '') : null)),
    h('tbody', null, upcoming.map((l) => h('tr', { class: l.person_id === me.id ? 'me' : '' },
      h('td', null, personName(store.data.byId.get(l.person_id))), h('td', null, fmtRange(l.start_date, l.end_date)), h('td', { class: 'n' }, diffDays(l.start_date, l.end_date) + 1),
      h('td', null, l.kind, l.note ? h('div', { class: 'muted', style: { fontSize: '12px' } }, l.note) : null), h('td', null, statusTag(l)), h('td', { class: 'muted', style: { whiteSpace: 'nowrap' } }, fmtStamp(l.created_at)),
      admin ? h('td', null, cancelBtn(l)) : null))))) : h('p', { class: 'muted' }, 'No upcoming leave.'));
  return root;
}
