// Independent check of the hard rules on a finished roster. Deliberately written without the
// engine's model code, so a mistake in the engine's bookkeeping cannot hide itself here.
//
// Hard rules:
//   1. every day has the required number of people on call (unless nobody is available)
//   2. nobody is on call twice on the same day
//   3. everyone on call is on the roster, employed that day and not on approved leave
//   4. locked days (before today, on/before freezeUntil, or pinned) are unchanged
// Returns { ok, errors: [text], unfillable: [date] }.

function addDay(d, n) {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
}

function weekday(d) {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).getUTCDay();
}

export function verifyRoster(input, assign) {
  const errors = [];
  const unfillable = [];
  const people = new Map(input.people.map((p) => [p.id, p]));
  const holidays = new Set((input.holidays || []).map((h) => h.date));
  const weekendDays = input.weekendDays || [5, 6, 0];
  const coverRule = (input.rules || []).find((r) => r.type === 'cover' && r.enabled !== false);
  const cp = { weekday: 1, weekend: 1, holiday: 1, ...((coverRule && coverRule.params) || {}) };
  const approvedLeave = (input.leave || []).filter((l) => !['pending', 'ballot', 'declined', 'cancelled'].includes(l.status));
  const onLeave = (id, d) => approvedLeave.some((l) => l.person_id === id && l.start_date <= d && l.end_date >= d);
  const employed = (p, d) => p.in_roster !== false
    && (!p.start_date || p.start_date <= d) && (!p.end_date || p.end_date >= d);
  const current = input.current || {};
  const locked = (d) => (input.today && d < input.today) || (input.freezeUntil && d <= input.freezeUntil) || !!(input.pinned && input.pinned[d]);

  for (let d = input.period.start; d <= input.period.end; d = addDay(d, 1)) {
    const need = holidays.has(d) ? cp.holiday : weekendDays.includes(weekday(d)) ? cp.weekend : cp.weekday;
    const got = (assign[d] || []).slice(0, Math.max(need, (assign[d] || []).length));
    const ids = got.filter((x) => x != null);
    if (locked(d)) {
      const was = (current[d] || []).filter((x) => x != null);
      if (JSON.stringify(was) !== JSON.stringify(ids)) errors.push(`${d}: locked day was changed.`);
      continue; // locked days are taken as worked, whatever they contain
    }
    if (new Set(ids).size !== ids.length) errors.push(`${d}: the same person is rostered twice.`);
    for (const id of ids) {
      const p = people.get(id);
      if (!p) { errors.push(`${d}: unknown person ${id}.`); continue; }
      if (!employed(p, d)) errors.push(`${d}: ${p.name} is not on the roster that day.`);
      if (onLeave(id, d)) errors.push(`${d}: ${p.name} is on leave.`);
    }
    if (ids.length < need) {
      const available = input.people.filter((p) => employed(p, d) && !onLeave(p.id, d)).length;
      if (available >= need) errors.push(`${d}: only ${ids.length} of ${need} on call although ${available} people are available.`);
      else unfillable.push(d);
    }
    if (ids.length > need) errors.push(`${d}: ${ids.length} people rostered but only ${need} needed.`);
  }
  return { ok: errors.length === 0, errors, unfillable };
}
