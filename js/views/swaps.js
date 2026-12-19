// Swaps: propose one (choose a colleague, click your days to give and theirs to take), answer
// requests, and see the history.
import { store, rpc, isAdmin } from '../api.js';
import { h, set, toast, errText, confirmBox, fmtStamp } from '../ui.js';
import { calendar } from '../calendar.js';
import { fmt, todayBrisbane, addDays, monthsBetween } from '../lib/dates.js';
import { personName, swapText } from '../lib/roster-data.js';

function onLeave(pid, d) {
  return store.raw.leave.some((l) => l.person_id === pid && l.status === 'approved' && l.start_date <= d && l.end_date >= d);
}

function employed(p, d) {
  return (!p.start_date || p.start_date <= d) && (!p.end_date || p.end_date >= d);
}

// Days next to each other that one person would be on call after the swap (outside Fri to Sun).
function closeCalls(assign, pid, dates) {
  const out = [];
  for (const d of dates) {
    for (const n of [addDays(d, -1), addDays(d, 1)]) {
      if ((assign[n] || []).includes(pid)) {
        const pair = [d, n].sort();
        const dw = new Date(pair[0] + 'T00:00:00Z').getUTCDay();
        if (dw === 5 || dw === 6) continue; // Fri-Sat, Sat-Sun inside a weekend block
        out.push(pair);
      }
    }
  }
  return out;
}

export async function swapsView({ refresh }) {
  const s = store.raw.settings;
  const me = store.me;
  const admin = isAdmin();
  const today = todayBrisbane();
  const data = store.data;
  const root = h('div');
  root.appendChild(h('h1', null, 'Swaps'));
  if (!s.published_version) {
    root.appendChild(h('div', { class: 'note' }, 'Swaps open once the roster is published.'));
    return root;
  }

  const swaps = store.raw.swaps;
  const nm = (id) => personName(data.byId.get(id));
  const lines = (sw) => h('ul', { style: { margin: '4px 0', paddingLeft: '18px' } },
    sw.give.length ? h('li', null, `${nm(sw.counterpart)} takes ${sw.give.map((d) => fmt(d)).join(', ')} from ${nm(sw.proposer)}`) : null,
    sw.take.length ? h('li', null, `${nm(sw.proposer)} takes ${sw.take.map((d) => fmt(d)).join(', ')} from ${nm(sw.counterpart)}`) : null);
  const answer = (sw, approve) => async (e) => {
    if (!approve && !(await confirmBox('Decline swap', `Decline swap ${sw.ref}?`, 'Decline', true))) return;
    e.target.disabled = true;
    try {
      const res = await rpc('respond_swap', { p_id: sw.id, p_approve: approve });
      toast(res.message, !res.ok);
      await refresh();
    } catch (err) { toast(errText(err), true); e.target.disabled = false; }
  };

  const incoming = swaps.filter((w) => w.status === 'pending' && w.counterpart === me.id);
  if (incoming.length) {
    root.appendChild(h('h2', null, 'Waiting for your answer'));
    for (const sw of incoming) {
      root.appendChild(h('div', { class: 'panel' },
        h('b', null, `${sw.ref}: ${nm(sw.proposer)} asks to swap`), lines(sw),
        sw.message ? h('p', null, h('i', null, `"${sw.message}"`)) : null,
        h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: answer(sw, true) }, 'Accept'), h('button', { onclick: answer(sw, false) }, 'Decline'))));
    }
  }
  if (admin) {
    const waiting = swaps.filter((w) => w.status === 'awaiting_admin');
    if (waiting.length) {
      root.appendChild(h('h2', null, 'Agreed swaps needing admin approval'));
      for (const sw of waiting) {
        root.appendChild(h('div', { class: 'panel' }, h('b', null, `${sw.ref}: ${nm(sw.proposer)} and ${nm(sw.counterpart)}`), lines(sw),
          h('div', { class: 'btns' }, h('button', { class: 'primary', onclick: answer(sw, true) }, 'Approve'), h('button', { onclick: answer(sw, false) }, 'Decline'))));
      }
    }
  }

  // ---- propose
  root.appendChild(h('h2', null, 'Propose a swap'));
  const colleagues = data.people.filter((p) => p.id !== me.id && p.status === 'active' && p.in_roster !== false);
  const sel = h('select', null, h('option', { value: '' }, 'Choose a colleague'), colleagues.map((p) => h('option', { value: p.id }, personName(p))));
  const give = new Set();
  const take = new Set();
  const calWrap = h('div');
  const summary = h('div');
  const msg = h('input', { type: 'text', maxlength: 300, placeholder: 'Optional message, e.g. reason or offer' });
  const send = h('button', { class: 'primary', disabled: true }, 'Send swap request');
  root.appendChild(h('p', null, 'Choose a colleague, then click your on-call days to give them (outlined in maroon) and their days you will take (outlined in blue). It can be one way. They are e-mailed and can accept by replying YES, by the link in the e-mail, or here. Once accepted the roster is updated and sent to everyone.'));
  root.appendChild(h('div', { class: 'row' }, h('label', null, h('span', null, 'Colleague'), sel), h('label', { style: { flex: '3 1 300px' } }, h('span', null, 'Message'), msg)));
  root.appendChild(summary);
  root.appendChild(h('div', { class: 'btns' }, send));
  root.appendChild(calWrap);

  const pendingDates = new Set(swaps.filter((w) => w.status === 'pending' || w.status === 'awaiting_admin').flatMap((w) => [...w.give, ...w.take]));

  function drawSummary() {
    const other = sel.value;
    const items = [];
    const problems = [];
    const warnings = [];
    if (other) {
      const op = data.byId.get(other);
      for (const d of give) {
        if (onLeave(other, d)) problems.push(`${personName(op)} is on leave on ${fmt(d)}.`);
        if (!employed(op, d)) problems.push(`${personName(op)} is not on the roster on ${fmt(d)}.`);
      }
      for (const d of take) {
        if (onLeave(me.id, d)) problems.push(`You are on leave on ${fmt(d)}.`);
        if (!employed(me, d)) problems.push(`You are not on the roster on ${fmt(d)}.`);
      }
      for (const d of [...give, ...take]) if (pendingDates.has(d)) warnings.push(`${fmt(d)} is already part of another pending swap.`);
      // what the roster would look like
      const after = JSON.parse(JSON.stringify(data.assign));
      for (const d of give) after[d] = after[d].map((x) => (x === me.id ? other : x));
      for (const d of take) after[d] = after[d].map((x) => (x === other ? me.id : x));
      for (const [a, b] of closeCalls(after, other, [...give])) warnings.push(`${personName(op)} would be on call on consecutive days: ${fmt(a)} and ${fmt(b)}.`);
      for (const [a, b] of closeCalls(after, me.id, [...take])) warnings.push(`You would be on call on consecutive days: ${fmt(a)} and ${fmt(b)}.`);
      if (give.size) items.push(h('div', null, h('b', null, 'You give: '), [...give].sort().map((d) => fmt(d)).join(', ')));
      if (take.size) items.push(h('div', null, h('b', null, 'You take: '), [...take].sort().map((d) => fmt(d)).join(', ')));
    }
    send.disabled = !other || (!give.size && !take.size) || problems.length > 0;
    set(summary, 
      items.length ? h('div', { class: 'panel' }, ...items) : null,
      problems.length ? h('div', { class: 'note bad' }, problems.map((p) => h('div', null, p))) : null,
      warnings.length ? h('div', { class: 'note warn' }, warnings.map((p) => h('div', null, p)), h('div', null, 'You can still send it; your colleague will see the same dates.')) : null);
  }

  function drawCal() {
    const other = sel.value;
    if (!other) { set(calWrap, h('p', { class: 'muted' }, 'Choose a colleague to see both rosters.')); return; }
    const months = monthsBetween(today > data.period.start ? today : data.period.start, data.period.end);
    const cal = calendar({
      start: data.period.start, end: data.period.end, months, wide: false,
      onPick: (d, el) => {
        if (d < today) return;
        const ids = data.assign[d] || [];
        if (ids.includes(me.id)) { give.has(d) ? give.delete(d) : give.add(d); el.classList.toggle('give'); }
        else if (ids.includes(other)) { take.has(d) ? take.delete(d) : take.add(d); el.classList.toggle('take'); }
        drawSummary();
      },
      render: (d, el) => {
        const ids = data.assign[d] || [];
        const row = data.rows.find((r) => r.date === d);
        if (row.holiday) { el.classList.add('ph'); el.appendChild(h('span', { class: 'phn' }, row.holiday.replace(' (observed)', ''))); }
        if (ids.includes(me.id)) { el.classList.add('mine'); el.appendChild(h('div', { class: 'oc pc', style: { '--pc': data.colours.get(me.id) } }, 'You')); }
        if (ids.includes(other)) { el.classList.add('theirs'); el.appendChild(h('div', { class: 'oc pc', style: { '--pc': data.colours.get(other) } }, data.byId.get(other).first_name)); }
        if (!ids.includes(me.id) && !ids.includes(other) && ids.length) el.appendChild(h('div', { class: 'off' }, row.names.join(', ')));
        if (onLeave(other, d)) el.appendChild(h('div', { class: 'off' }, `${data.byId.get(other).first_name} on leave`));
        if (onLeave(me.id, d)) el.appendChild(h('div', { class: 'off' }, 'You on leave'));
        if (give.has(d)) el.classList.add('give');
        if (take.has(d)) el.classList.add('take');
        if (d < today) el.classList.add('past');
      },
    });
    set(calWrap, h('div', { class: 'legend' },
      h('span', null, h('i', { style: { boxShadow: 'inset 3px 0 0 var(--accent)' } }), 'Your on-call'),
      h('span', null, h('i', { style: { borderBottom: '2px solid var(--blue)' } }), 'Their on-call'),
      h('span', null, h('i', { style: { outline: '2px solid var(--accent)' } }), 'You give'),
      h('span', null, h('i', { style: { outline: '2px solid var(--blue)' } }), 'You take')), cal.el);
  }

  sel.onchange = () => { give.clear(); take.clear(); drawCal(); drawSummary(); };
  send.onclick = async () => {
    send.disabled = true;
    try {
      const res = await rpc('propose_swap', { p_counterpart: sel.value, p_give: [...give].sort(), p_take: [...take].sort(), p_message: msg.value || null });
      toast(`Swap ${res.ref} sent to ${nm(sel.value)}.`);
      await refresh();
    } catch (e) { toast(errText(e), true); send.disabled = false; }
  };
  drawCal();

  // ---- my outgoing + history
  const outgoing = swaps.filter((w) => (w.status === 'pending' || w.status === 'awaiting_admin') && w.proposer === me.id);
  if (outgoing.length) {
    root.appendChild(h('h2', null, 'Your requests waiting for an answer'));
    for (const sw of outgoing) {
      root.appendChild(h('div', { class: 'panel' }, h('b', null, `${sw.ref} to ${nm(sw.counterpart)}`), sw.status === 'awaiting_admin' ? h('span', { class: 'tag warn' }, ' accepted, waiting for admin') : null, lines(sw),
        h('div', { class: 'btns' }, h('button', { onclick: async (e) => {
          if (!(await confirmBox('Cancel swap', `Cancel swap request ${sw.ref}?`, 'Cancel request', true))) return;
          e.target.disabled = true;
          try { await rpc('cancel_swap', { p_id: sw.id }); toast('Swap request cancelled.'); await refresh(); } catch (err) { toast(errText(err), true); }
        } }, 'Cancel request'))));
    }
  }

  root.appendChild(h('h2', null, 'All swaps'));
  if (!swaps.length) root.appendChild(h('p', { class: 'muted' }, 'No swaps yet.'));
  else {
    root.appendChild(h('div', { class: 'scroll' }, h('table', { class: 't' },
      h('thead', null, h('tr', null, h('th', null, 'Ref'), h('th', null, 'Swap'), h('th', null, 'Status'), h('th', null, 'Asked'), h('th', null, 'Answered'))),
      h('tbody', null, swaps.map((w) => h('tr', { class: w.proposer === me.id || w.counterpart === me.id ? 'me' : '' },
        h('td', { class: 'mono' }, w.ref),
        h('td', null, swapText(w, data.byId, (d) => fmt(d)), w.message ? h('div', { class: 'muted', style: { fontSize: '12px' } }, `"${w.message}"`) : null),
        h('td', null, h('span', { class: `tag ${w.status === 'approved' ? 'good' : ['declined', 'failed', 'expired', 'cancelled'].includes(w.status) ? 'bad' : 'warn'}` }, w.status.replace('_', ' ')),
          w.fail_reason ? h('div', { class: 'muted', style: { fontSize: '12px' } }, w.fail_reason) : null),
        h('td', { class: 'muted', style: { whiteSpace: 'nowrap' } }, fmtStamp(w.created_at)),
        h('td', { class: 'muted', style: { whiteSpace: 'nowrap' } }, w.responded_at ? `${fmtStamp(w.responded_at)}${w.responded_via ? ` (${w.responded_via})` : ''}` : '')))))));
  }
  return root;
}
