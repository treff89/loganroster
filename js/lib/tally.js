// Per-person on-call tally: weekdays, weekend days (and weekends), public holidays, total,
// fair-share target, leave days. Shared by the site, the exports and the e-mails.
import { buildModel } from './engine.js';

export function computeTally(input, assign, { upTo } = {}) {
  const M = buildModel({ ...input, current: assign, today: null });
  const rows = M.people.map((p, pi) => ({
    id: p.id, name: p.name, inRoster: p.inRoster, fte: p.fte,
    weekday: 0, weekend: 0, holiday: 0, total: 0, weekends: 0,
    done: 0,
    target: M.target[pi].reduce((a, b) => a + b, 0),
    targetCat: M.target[pi],
    leaveDays: 0,
  }));
  const groupSeen = M.people.map(() => new Set());
  for (let i = 0; i < M.D; i++) {
    const d = M.days[i];
    const seen = new Set();
    for (const id of assign[d] || []) {
      const p = M.pIndex.get(id);
      if (p == null || seen.has(p)) continue;
      seen.add(p);
      const r = rows[p];
      const c = M.cat[i];
      if (c === 2) r.holiday++; else if (c === 1) r.weekend++; else r.weekday++;
      r.total++;
      if (upTo && d < upTo) r.done++;
      const g = M.groupOf[i];
      if (g >= 0 && !groupSeen[p].has(g)) { groupSeen[p].add(g); r.weekends++; }
    }
    for (let p = 0; p < M.P; p++) if (M.onLeave[p][i]) rows[p].leaveDays++;
  }
  for (const r of rows) r.diff = r.total - r.target;
  return rows;
}
