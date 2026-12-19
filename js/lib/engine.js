// On-call allocation engine.
//
// The roster is a set of slots (date, slot number). Every slot must be filled by somebody who
// is employed and not on leave that day (hard limits); past or pinned dates are fixed. Within
// those limits the engine minimises a weighted sum of rule penalties. The weight of each rule
// comes from its position in the admin's priority list: each step up multiplies the weight by
// `priorityBase`. Search is simulated annealing over unit moves (whole Friday-to-Sunday
// blocks or single days) and swaps, started from a greedy fill, with several restarts.
//
// The same module runs in the browser (in a worker), in Node for the tests, and in Deno in the
// Supabase edge functions, so it has no dependencies beyond ./dates.js and ./rules.js.

import { range, dow, fmt, fmtRange } from './dates.js';
import { RULE_TYPES, dayName } from './rules.js';

const CAT_WEEKDAY = 0, CAT_WEEKEND = 1, CAT_HOLIDAY = 2;
export const CATEGORY_NAMES = ['Weekday', 'Weekend', 'Public holiday'];

// ---------------------------------------------------------------- model

export function buildModel(input) {
  const start = input.period.start, end = input.period.end;
  const days = range(start, end);
  const D = days.length;
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const holName = new Map((input.holidays || []).map((h) => [h.date, h.name]));
  const weekendDays = input.weekendDays || [5, 6, 0];
  const dows = days.map(dow);
  const cat = days.map((d, i) => (holName.has(d) ? CAT_HOLIDAY : weekendDays.includes(dows[i]) ? CAT_WEEKEND : CAT_WEEKDAY));

  const allRules = (input.rules || []).filter((r) => r.enabled !== false && RULE_TYPES[r.type]);
  const params = (r) => ({ ...RULE_TYPES[r.type].defaults, ...(r.params || {}) });
  const coverRule = allRules.find((r) => r.type === 'cover');
  const coverP = coverRule ? params(coverRule) : { weekday: 1, weekend: 1, holiday: 1 };
  const cover = cat.map((c) => (c === CAT_HOLIDAY ? coverP.holiday : c === CAT_WEEKEND ? coverP.weekend : coverP.weekday));

  // People
  const people = input.people.map((p) => ({
    id: p.id,
    name: p.name,
    inRoster: p.in_roster !== false,
    fte: p.fte == null ? 1 : Number(p.fte),
    start: p.start_date || start,
    end: p.end_date || end,
    credit: p.credit || {},
  }));
  const P = people.length;
  const pIndex = new Map(people.map((p, i) => [p.id, i]));

  const avail = people.map((p) => days.map((d) => p.inRoster && d >= p.start && d <= p.end));
  const onLeave = people.map(() => new Uint8Array(D));
  const pending = people.map(() => new Uint8Array(D));
  const leaveRuns = people.map(() => []);
  for (const l of input.leave || []) {
    const p = pIndex.get(l.person_id);
    if (p == null) continue;
    if (l.status === 'declined' || l.status === 'cancelled') continue;
    const s = l.start_date < start ? start : l.start_date;
    const e = l.end_date > end ? end : l.end_date;
    if (l.status === 'pending' || l.status === 'ballot') {
      for (let d = s; d <= e; d = nextDay(d)) { const i = dayIndex.get(d); if (i != null) pending[p][i] = 1; }
      continue;
    }
    leaveRuns[p].push([l.start_date, l.end_date]);
    for (let d = s; d <= e; d = nextDay(d)) {
      const i = dayIndex.get(d);
      if (i != null) { avail[p][i] = false; onLeave[p][i] = 1; }
    }
  }

  // Weekend groups (always computed: used for tallies, weekend spacing and, when the rule is on,
  // for keeping one person across the block).
  const blockRule = allRules.find((r) => r.type === 'weekend_block');
  const blockDays = blockRule ? params(blockRule).days : weekendDays;
  const withHolidays = blockRule ? !!params(blockRule).withHolidays : false;
  const groupOf = new Int32Array(D).fill(-1);
  const groups = [];
  if (blockDays && blockDays.length) {
    for (let i = 0; i < D; i++) {
      if (groupOf[i] !== -1) continue;
      // A group starts on the first block day, or on the period's first day mid-block.
      const pos = blockDays.indexOf(dows[i]);
      if (pos === -1) continue;
      if (pos !== 0 && i !== 0) continue;
      const g = [];
      for (let k = pos, j = i; k < blockDays.length && j < D && dows[j] === blockDays[k]; k++, j++) g.push(j);
      if (withHolidays) {
        while (g[0] - 1 >= 0 && cat[g[0] - 1] === CAT_HOLIDAY && groupOf[g[0] - 1] === -1) g.unshift(g[0] - 1);
        while (g[g.length - 1] + 1 < D && cat[g[g.length - 1] + 1] === CAT_HOLIDAY) g.push(g[g.length - 1] + 1);
      }
      const id = groups.length;
      groups.push(g);
      for (const j of g) groupOf[j] = id;
    }
  }

  // Locked days: past (before input.today), on/before freezeUntil, or pinned.
  const current = input.current || {};
  const locked = new Uint8Array(D);
  for (let i = 0; i < D; i++) {
    const d = days[i];
    if ((input.today && d < input.today) || (input.freezeUntil && d <= input.freezeUntil) || (input.pinned && input.pinned[d])) locked[i] = 1;
  }
  const cur = days.map((d) => (current[d] || []).map((id) => (id == null ? -1 : pIndex.has(id) ? pIndex.get(id) : -1)));

  // Roster preference rules with weights from their order.
  const base = input.priorityBase || 4;
  const roster = allRules.filter((r) => RULE_TYPES[r.type].kind === 'roster');
  const n = roster.length;
  const prefs = roster.map((r, k) => ({
    id: r.id, type: r.type, label: RULE_TYPES[r.type].label, params: params(r),
    weight: Math.pow(base, n - 1 - k),
    person: r.params && r.params.person_id != null ? pIndex.get(r.params.person_id) : null,
  }));
  const topWeight = Math.pow(base, Math.max(n - 1, 0));
  let stabilityWeight = 0;
  if (input.stability === 'keep') stabilityWeight = topWeight * base;
  else if (input.stability === 'balanced') stabilityWeight = Math.pow(base, Math.floor((n - 1) / 2));
  const pendingWeight = topWeight * base * base;

  // Leave buffers
  const bufferRule = prefs.find((r) => r.type === 'leave_buffer');
  const buffer = people.map(() => new Uint8Array(D));
  if (bufferRule) {
    for (let p = 0; p < P; p++) {
      for (const [s, e] of leaveRuns[p]) {
        for (let k = 1; k <= bufferRule.params.before; k++) { const i = dayIndex.get(shift(s, -k)); if (i != null && !onLeave[p][i]) buffer[p][i] = 1; }
        for (let k = 1; k <= bufferRule.params.after; k++) { const i = dayIndex.get(shift(e, k)); if (i != null && !onLeave[p][i]) buffer[p][i] = 1; }
      }
    }
  }

  // Fair-share targets.
  const fairRule = prefs.find((r) => r.type === 'fair_share');
  const leaveReduces = fairRule ? !!fairRule.params.leaveReduces : false;
  const T = [0, 0, 0];
  for (let i = 0; i < D; i++) T[cat[i]] += cover[i];
  const w = people.map((p, pi) => {
    if (!p.inRoster) return 0;
    let employed = 0;
    for (let i = 0; i < D; i++) if (days[i] >= p.start && days[i] <= p.end && (!leaveReduces || !onLeave[pi][i])) employed++;
    return p.fte * employed;
  });
  const W = w.reduce((a, b) => a + b, 0) || 1;
  const creditKeys = ['weekday', 'weekend', 'holiday'];
  // Public holidays spent on leave: optionally count them as if worked, so leave over Easter
  // does not leave the person "owed" public holidays later in the term.
  const phRule = prefs.find((r) => r.type === 'fair_holidays');
  const leavePH = people.map((p, pi) => {
    if (!phRule || !phRule.params.leaveCounts || !p.inRoster) return 0;
    let n = 0;
    for (let i = 0; i < D; i++) if (cat[i] === CAT_HOLIDAY && onLeave[pi][i] && days[i] >= p.start && days[i] <= p.end) n += cover[i] / Math.max(1, cover[i]);
    return n;
  });
  const extra = people.map((p, pi) => creditKeys.map((k, c) => (p.inRoster ? Number(p.credit[k] || 0) : 0) + (c === CAT_HOLIDAY ? leavePH[pi] : 0)));
  const extraSum = creditKeys.map((_, c) => extra.reduce((a, e) => a + e[c], 0));
  const target = people.map((p, pi) => creditKeys.map((k, c) => (T[c] + extraSum[c]) * w[pi] / W - extra[pi][c]));

  // Average number of weekend-category days per block (about 3 for Friday to Sunday).
  let weekendUnit = 1;
  if (blockRule && groups.length) {
    let wd = 0, ng = 0;
    for (const g of groups) { const k = g.filter((i) => cat[i] === CAT_WEEKEND).length; if (k) { wd += k; ng++; } }
    if (ng) weekendUnit = wd / ng;
  }

  const monthOf = days.map((d) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)));
  const fairW = fairRule ? fairRule.weight * (fairRule.params.compensate ? 1 : 0.5) : 0;

  return {
    weekendUnit, monthOf, share: w, fairW,
    input, days, D, dayIndex, dows, cat, cover, holName, people, P, pIndex, avail, onLeave, pending,
    groups, groupOf, blockActive: !!blockRule, locked, cur, prefs, stabilityWeight, pendingWeight,
    buffer, target, T, topWeight, base,
  };
}

function nextDay(d) { return shift(d, 1); }
function shift(d, n) {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, dd + n));
  return t.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- cost

// Returns per-rule raw penalties for person p given has[i] (1 if on call on day i).
const CNT = new Float64Array(3);
const DOWC = new Int32Array(7);

// idx: sorted array of the day indices on which person p is on call.
function personPenalties(M, p, idx, out) {
  const { cat, dows, groupOf, prefs } = M;
  const cnt = CNT; cnt[0] = 0; cnt[1] = 0; cnt[2] = 0;
  const dowCnt = DOWC; dowCnt.fill(0);
  let stab = 0, pend = 0;
  const pendP = M.pending[p];
  const stabOn = M.stabilityWeight > 0;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    const c = cat[i];
    cnt[c]++;
    if (c === CAT_WEEKDAY) dowCnt[dows[i]]++;
    if (stabOn && !M.locked[i] && !M.cur[i].includes(p)) stab++;
    if (pendP[i]) pend++;
  }
  const tgt = M.target[p];
  for (let r = 0; r < prefs.length; r++) {
    const rule = prefs[r];
    let pen = 0;
    switch (rule.type) {
      case 'fair_share': {
        const tot = cnt[0] + cnt[1] + cnt[2];
        const tt = tgt[0] + tgt[1] + tgt[2];
        // Weekend fairness is measured in whole weekends (blocks) when blocks are kept, so the
        // allocator never splits a block just to even out single weekend days. The total is a
        // light tie-break: people doing an extra weekend do slightly fewer weekdays.
        pen = sq(cnt[0] - tgt[0]) + sq((cnt[1] - tgt[1]) / M.weekendUnit) + (rule.params.compensate ? 1 : 0.25) * sq(tot - tt);
        break;
      }
      case 'fair_holidays':
        pen = sq(cnt[2] - tgt[2]);
        break;
      case 'weekend_block': {
        // number of blocks this person only partly covers
        let lastG = -1, k = 0;
        for (const i of idx) {
          const g = groupOf[i];
          if (g !== lastG) {
            if (lastG >= 0 && k < M.groups[lastG].length) pen++;
            lastG = g; k = 0;
          }
          if (g >= 0) k++;
        }
        if (lastG >= 0 && k < M.groups[lastG].length) pen++;
        break;
      }
      case 'regular_weekday': {
        let tot = 0, mx = 0;
        for (let d = 0; d < 7; d++) { tot += dowCnt[d]; if (dowCnt[d] > mx) mx = dowCnt[d]; }
        pen = tot - mx;
        break;
      }
      case 'spacing': {
        const g = rule.params.minGap;
        for (let k = 1; k < idx.length; k++) {
          const a = idx[k - 1], b = idx[k];
          if (M.blockActive && groupOf[a] >= 0 && groupOf[a] === groupOf[b]) continue;
          const gap = b - a;
          if (gap < g) pen += g - gap;
        }
        break;
      }
      case 'weekend_gap': {
        const minDays = rule.params.minWeeks * 7;
        let last = -1, lastStart = -1;
        for (const i of idx) {
          const gg = groupOf[i];
          if (gg < 0 || gg === last) continue;
          const s = M.groups[gg][0];
          if (lastStart >= 0 && s - lastStart < minDays) pen += Math.ceil((minDays - (s - lastStart)) / 7);
          last = gg; lastStart = s;
        }
        break;
      }
      case 'max_in_window': {
        const { max, days } = rule.params;
        let lo = 0;
        for (let hi = 0; hi < idx.length; hi++) {
          while (idx[hi] - idx[lo] >= days) lo++;
          const c = hi - lo + 1;
          if (c > max) pen += 1;
        }
        break;
      }
      case 'leave_buffer':
        for (const i of idx) if (M.buffer[p][i]) pen++;
        break;
      case 'max_weekends_month': {
        // weekends counted in the month the weekend starts
        let lastG = -1, curMonth = -1, cntM = 0;
        for (const i of idx) {
          const g = groupOf[i];
          if (g < 0 || g === lastG) continue;
          lastG = g;
          const mo = M.monthOf[M.groups[g][0]];
          if (mo !== curMonth) { curMonth = mo; cntM = 0; }
          cntM++;
          if (cntM > rule.params.max) pen++;
        }
        break;
      }
      case 'person_avoid_days':
        if (rule.person === p) for (const i of idx) if (rule.params.days.includes(dows[i])) pen++;
        break;
      case 'person_prefer_days':
        if (rule.person === p) for (const i of idx) if (cat[i] === CAT_WEEKDAY && !rule.params.days.includes(dows[i])) pen++;
        break;
      default:
        break;
    }
    out[r] = pen;
  }
  out[prefs.length] = stab;
  out[prefs.length + 1] = pend;
  // not a penalty: deviation of the total from the fair share (for the spread term)
  out[prefs.length + 2] = M.people[p].inRoster && M.share[p] > 0 ? cnt[0] + cnt[1] + cnt[2] - (tgt[0] + tgt[1] + tgt[2]) : 0;
  return out;
}

function sq(x) { return x * x; }

function weighted(M, pens) {
  let c = 0;
  for (let r = 0; r < M.prefs.length; r++) c += M.prefs[r].weight * pens[r];
  c += M.stabilityWeight * pens[M.prefs.length];
  c += M.pendingWeight * pens[M.prefs.length + 1];
  return c;
}

// ---------------------------------------------------------------- state

function makeState(M) {
  const assign = M.days.map((_, i) => new Int32Array(M.cover[i]).fill(-1));
  const has = M.people.map(() => new Uint8Array(M.D));
  const list = M.people.map(() => []);
  return { assign, has, list };
}

function cloneState(S) {
  return { assign: S.assign.map((a) => Int32Array.from(a)), has: S.has.map((h) => Uint8Array.from(h)), list: S.list.map((l) => l.slice()) };
}

function setSlot(S, i, s, p) {
  const old = S.assign[i][s];
  if (old >= 0) {
    // only clear "has" if the person has no other slot that day
    let other = false;
    for (let k = 0; k < S.assign[i].length; k++) if (k !== s && S.assign[i][k] === old) other = true;
    if (!other) { S.has[old][i] = 0; listRemove(S.list[old], i); }
  }
  S.assign[i][s] = p;
  if (p >= 0 && !S.has[p][i]) { S.has[p][i] = 1; listInsert(S.list[p], i); }
}

function listInsert(l, i) {
  let k = l.length;
  l.push(i);
  while (k > 0 && l[k - 1] > i) { l[k] = l[k - 1]; k--; }
  l[k] = i;
}

function listRemove(l, i) {
  const k = l.indexOf(i);
  if (k >= 0) l.splice(k, 1);
}

function listFromHas(h) {
  const o = [];
  for (let i = 0; i < h.length; i++) if (h[i]) o.push(i);
  return o;
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- solve

export function solve(input, opts = {}) {
  const M = buildModel(input);
  const restarts = opts.restarts || 4;
  const iterations = opts.iterations || 400 * M.D * Math.max(4, M.P);
  const seed0 = opts.seed == null ? 12345 : opts.seed;
  let best = null;
  for (let r = 0; r < restarts; r++) {
    const res = anneal(M, { iterations, seed: seed0 + r * 7919, onProgress: opts.onProgress, run: r, restarts });
    if (!best || res.cost < best.cost) best = res;
  }
  const assign = toAssign(M, best.S);
  return { assign, cost: best.cost, report: evaluateModel(M, assign) };
}

function buildUnits(M) {
  const single = [];
  const blocks = [];
  const blockSingles = [];
  for (let i = 0; i < M.D; i++) {
    if (M.locked[i]) continue;
    for (let s = 0; s < M.cover[i]; s++) {
      if (M.blockActive && M.groupOf[i] >= 0) blockSingles.push({ days: [i], s });
      else single.push({ days: [i], s });
    }
  }
  if (M.blockActive) {
    for (const g of M.groups) {
      const free = g.filter((i) => !M.locked[i]);
      if (!free.length) continue;
      const maxCover = Math.max(...free.map((i) => M.cover[i]));
      for (let s = 0; s < maxCover; s++) {
        const days = free.filter((i) => s < M.cover[i]);
        if (days.length) blocks.push({ days, s });
      }
    }
  }
  return { single, blocks, blockSingles };
}

function canTake(M, S, p, u) {
  for (const i of u.days) {
    if (!M.avail[p][i]) return false;
    const a = S.assign[i];
    for (let k = 0; k < a.length; k++) if (k !== u.s && a[k] === p) return false;
  }
  return true;
}

function anneal(M, { iterations, seed, onProgress, run, restarts }) {
  const rand = rng(seed);
  const S = makeState(M);
  const nr = M.prefs.length + 3;
  const pens = M.people.map(() => new Float64Array(nr));
  const cost = new Float64Array(M.P);
  const tmp = new Float64Array(nr);

  // Locked days from the current roster.
  for (let i = 0; i < M.D; i++) {
    if (!M.locked[i]) continue;
    const c = M.cur[i];
    for (let s = 0; s < M.cover[i]; s++) if (c[s] != null && c[s] >= 0) setSlot(S, i, s, c[s]);
  }
  // When keeping the current roster matters, start from it: every slot whose person is still
  // available stays, so the search can only end on something better than the current roster
  // (after counting the cost of each change), never on an equally good but different one.
  if (M.stabilityWeight > 0) {
    for (let i = 0; i < M.D; i++) {
      if (M.locked[i]) continue;
      const c = M.cur[i];
      for (let s = 0; s < M.cover[i]; s++) {
        const p = c[s];
        if (p == null || p < 0 || !M.avail[p][i] || S.assign[i].includes(p)) continue;
        setSlot(S, i, s, p);
      }
    }
  }
  const units = buildUnits(M);
  const allUnits = [...units.blocks, ...units.single];

  const recost = (p) => { personPenalties(M, p, S.list[p], pens[p]); cost[p] = weighted(M, pens[p]); dev[p] = pens[p][nr - 1]; };
  const dev = new Float64Array(M.P);
  const inR = M.people.map((p, i) => p.inRoster && M.share[i] > 0);
  // Minimax fairness: the gap between the most over- and most under-rostered person.
  const spreadCost = (dv) => {
    if (!M.fairW) return 0;
    let mx = -Infinity, mn = Infinity;
    for (let p = 0; p < M.P; p++) if (inR[p]) { if (dv[p] > mx) mx = dv[p]; if (dv[p] < mn) mn = dv[p]; }
    return mx === -Infinity ? 0 : M.fairW * (mx - mn);
  };
  for (let p = 0; p < M.P; p++) recost(p);

  // Greedy fill: most constrained units first, then by date.
  const order = allUnits.map((u) => ({ u, n: M.people.reduce((a, _, p) => a + (canTake(M, S, p, u) ? 1 : 0), 0), r: rand() }))
    .sort((a, b) => a.n - b.n || a.u.days[0] - b.u.days[0] || a.r - b.r);
  for (const { u } of order) {
    if (u.days.some((i) => S.assign[i][u.s] >= 0)) continue; // kept from the current roster (gaps filled below)
    let bestP = -1, bestDelta = Infinity;
    for (let p = 0; p < M.P; p++) {
      if (!canTake(M, S, p, u)) continue;
      for (const i of u.days) setSlot(S, i, u.s, p);
      personPenalties(M, p, S.list[p], tmp);
      const delta = weighted(M, tmp) - cost[p] + rand() * 1e-6;
      for (const i of u.days) setSlot(S, i, u.s, -1);
      if (delta < bestDelta) { bestDelta = delta; bestP = p; }
    }
    if (bestP < 0 && u.days.length > 1) continue; // block cannot be held by one person: fill days singly below
    if (bestP >= 0) { for (const i of u.days) setSlot(S, i, u.s, bestP); recost(bestP); }
  }
  // Fill any remaining empty slots one day at a time.
  for (let i = 0; i < M.D; i++) {
    if (M.locked[i]) continue;
    for (let s = 0; s < M.cover[i]; s++) {
      if (S.assign[i][s] >= 0) continue;
      const u = { days: [i], s };
      let bestP = -1, bestDelta = Infinity;
      for (let p = 0; p < M.P; p++) {
        if (!canTake(M, S, p, u)) continue;
        setSlot(S, i, s, p);
        personPenalties(M, p, S.list[p], tmp);
        const delta = weighted(M, tmp) - cost[p];
        setSlot(S, i, s, -1);
        if (delta < bestDelta) { bestDelta = delta; bestP = p; }
      }
      if (bestP >= 0) { setSlot(S, i, s, bestP); recost(bestP); }
    }
  }

  const freeUnits = { single: units.single, blocks: units.blocks, blockSingles: units.blockSingles };
  const hasAny = freeUnits.single.length + freeUnits.blocks.length + freeUnits.blockSingles.length > 0;
  let total = cost.reduce((a, b) => a + b, 0) + spreadCost(dev);
  if (!hasAny || M.P < 2) return { S, cost: total };
  const devTry = new Float64Array(M.P);

  // Temperature from a sample of move sizes.
  let T0 = M.topWeight * 2, T1 = 0.01;
  let bestCost = total, bestS = cloneState(S);
  const affected = [];
  const saveAssign = [];
  const progressEvery = Math.max(1, Math.floor(iterations / 50));

  for (let it = 0; it < iterations; it++) {
    const T = T0 * Math.pow(T1 / T0, it / iterations);
    affected.length = 0;
    saveAssign.length = 0;
    const r = rand();
    let ok = false;
    if (r < 0.5) {
      // reassign a unit
      const pool = pickPool(freeUnits, rand);
      if (!pool.length) continue;
      const u = pool[(rand() * pool.length) | 0];
      const q = (rand() * M.P) | 0;
      if (!canTake(M, S, q, u)) continue;
      let same = true;
      for (const i of u.days) if (S.assign[i][u.s] !== q) same = false;
      if (same) continue;
      for (const i of u.days) {
        const old = S.assign[i][u.s];
        saveAssign.push(i, u.s, old);
        if (old >= 0 && !affected.includes(old)) affected.push(old);
        setSlot(S, i, u.s, q);
      }
      if (!affected.includes(q)) affected.push(q);
      ok = true;
    } else {
      // swap the holders of two units of the same kind
      const pool = pickPool(freeUnits, rand);
      if (pool.length < 2) continue;
      const u1 = pool[(rand() * pool.length) | 0];
      let u2;
      if (pool !== freeUnits.blocks && rand() < 0.5) {
        // prefer the same weekday (keeps regular days) a few weeks away
        const i2 = u1.days[0] + 7 * (1 + ((rand() * 6) | 0)) * (rand() < 0.5 ? -1 : 1);
        if (i2 < 0 || i2 >= M.D || M.locked[i2] || u1.s >= M.cover[i2]) continue;
        u2 = { days: [i2], s: u1.s };
      } else {
        u2 = pool[(rand() * pool.length) | 0];
      }
      const h1 = holder(S, u1), h2 = holder(S, u2);
      if (h1 < 0 || h2 < 0 || h1 === h2) continue;
      if (overlaps(u1, u2)) continue;
      // check availability with the other unit's days
      clearUnit(S, u1, saveAssign); clearUnit(S, u2, saveAssign);
      if (canTake(M, S, h2, u1) && canTake(M, S, h1, u2)) {
        for (const i of u1.days) setSlot(S, i, u1.s, h2);
        for (const i of u2.days) setSlot(S, i, u2.s, h1);
        affected.push(h1, h2);
        ok = true;
      } else {
        restore(S, saveAssign);
        continue;
      }
    }
    if (!ok) continue;
    let before = spreadCost(dev), after = 0;
    devTry.set(dev);
    for (const p of affected) {
      before += cost[p];
      personPenalties(M, p, S.list[p], tmp);
      after += weighted(M, tmp);
      devTry[p] = tmp[nr - 1];
    }
    after += spreadCost(devTry);
    const delta = after - before;
    if (delta <= 0 || rand() < Math.exp(-delta / T)) {
      for (const p of affected) recost(p);
      total += delta;
      if (total < bestCost - 1e-9) { bestCost = total; bestS = cloneState(S); }
    } else {
      restore(S, saveAssign);
    }
    if (onProgress && it % progressEvery === 0) onProgress((run + it / iterations) / restarts);
  }
  // final recompute for exactness
  let exact = 0;
  for (let p = 0; p < M.P; p++) { personPenalties(M, p, bestS.list[p], tmp); exact += weighted(M, tmp); devTry[p] = tmp[nr - 1]; }
  exact += spreadCost(devTry);
  return { S: bestS, cost: exact };
}

function pickPool(U, rand) {
  const r = rand();
  if (U.blocks.length && r < 0.35) return U.blocks;
  if (U.blockSingles.length && r < 0.45) return U.blockSingles;
  return U.single.length ? U.single : (U.blocks.length ? U.blocks : U.blockSingles);
}

function holder(S, u) {
  let h = S.assign[u.days[0]][u.s];
  for (const i of u.days) if (S.assign[i][u.s] !== h) return -1;
  return h;
}

function overlaps(a, b) {
  for (const i of a.days) if (b.days.includes(i)) return true;
  return false;
}

function clearUnit(S, u, save) {
  for (const i of u.days) { save.push(i, u.s, S.assign[i][u.s]); setSlot(S, i, u.s, -1); }
}

function restore(S, save) {
  for (let k = save.length - 3; k >= 0; k -= 3) setSlot(S, save[k], save[k + 1], save[k + 2]);
}

function toAssign(M, S) {
  const out = {};
  for (let i = 0; i < M.D; i++) out[M.days[i]] = Array.from(S.assign[i], (p) => (p >= 0 ? M.people[p].id : null));
  return out;
}

// ---------------------------------------------------------------- evaluation / report

export function evaluate(input, assign) {
  return evaluateModel(buildModel(input), assign);
}

function evaluateModel(M, assign) {
  const has = M.people.map(() => new Uint8Array(M.D));
  const uncovered = [];
  const conflicts = [];
  for (let i = 0; i < M.D; i++) {
    const a = assign[M.days[i]] || [];
    for (let s = 0; s < M.cover[i]; s++) {
      const id = a[s];
      if (id == null) { uncovered.push(M.days[i]); continue; }
      const p = M.pIndex.get(id);
      if (p == null) continue;
      has[p][i] = 1;
      if (M.onLeave[p][i]) conflicts.push(`${M.people[p].name} is on leave on ${fmt(M.days[i])} but rostered on call.`);
      else if (!M.avail[p][i]) conflicts.push(`${M.people[p].name} is not employed on ${fmt(M.days[i])} but rostered on call.`);
    }
  }
  const nr = M.prefs.length + 3;
  const pens = M.people.map((_, p) => personPenalties(M, p, listFromHas(has[p]), new Float64Array(nr)));
  const rules = M.prefs.map((rule, r) => {
    const raw = pens.reduce((a, pp) => a + pp[r], 0);
    return { id: rule.id, type: rule.type, label: rule.label, penalty: round2(raw), weighted: raw * rule.weight, items: ruleItems(M, rule, has) };
  });
  let cost = 0;
  for (let p = 0; p < M.P; p++) cost += weighted(M, pens[p]);
  // Fairness summary: spread (largest minus smallest deviation from fair share) per category.
  const spread = (fnDev) => {
    let mx = -Infinity, mn = Infinity;
    for (let p = 0; p < M.P; p++) {
      if (!M.people[p].inRoster || !(M.share[p] > 0)) continue;
      const d = fnDev(p);
      if (d > mx) mx = d;
      if (d < mn) mn = d;
    }
    return mx === -Infinity ? 0 : round2(mx - mn);
  };
  const cnt = M.people.map(() => [0, 0, 0]);
  for (let p = 0; p < M.P; p++) for (let i = 0; i < M.D; i++) if (has[p][i]) cnt[p][M.cat[i]]++;
  const tgt = M.target;
  const fairness = {
    total: spread((p) => cnt[p][0] + cnt[p][1] + cnt[p][2] - tgt[p][0] - tgt[p][1] - tgt[p][2]),
    weekday: spread((p) => cnt[p][0] - tgt[p][0]),
    weekend: spread((p) => cnt[p][1] - tgt[p][1]),
    holiday: spread((p) => cnt[p][2] - tgt[p][2]),
  };
  if (M.fairW) cost += M.fairW * fairness.total;
  return { uncovered, conflicts, rules, cost, fairness };
}

function round2(x) { return Math.round(x * 100) / 100; }

function ruleItems(M, rule, has) {
  const items = [];
  const name = (p) => M.people[p].name;
  const days = (p) => { const o = []; for (let i = 0; i < M.D; i++) if (has[p][i]) o.push(i); return o; };
  switch (rule.type) {
    case 'weekend_block':
      for (const g of M.groups) {
        const holders = new Set();
        for (const i of g) for (let p = 0; p < M.P; p++) if (has[p][i]) holders.add(p);
        if (holders.size > Math.max(...g.map((i) => M.cover[i]))) {
          items.push(`${fmtRange(M.days[g[0]], M.days[g[g.length - 1]])} is split: ${[...holders].map(name).join(', ')}.`);
        }
      }
      break;
    case 'spacing': {
      const gmin = rule.params.minGap;
      for (let p = 0; p < M.P; p++) {
        const idx = days(p);
        for (let k = 1; k < idx.length; k++) {
          const a = idx[k - 1], b = idx[k];
          if (M.blockActive && M.groupOf[a] >= 0 && M.groupOf[a] === M.groupOf[b]) continue;
          if (b - a < gmin) items.push(`${name(p)}: ${fmt(M.days[a])} and ${fmt(M.days[b])}.`);
        }
      }
      break;
    }
    case 'regular_weekday':
      for (let p = 0; p < M.P; p++) {
        if (!M.people[p].inRoster) continue;
        const c = [0, 0, 0, 0, 0, 0, 0];
        for (const i of days(p)) if (M.cat[i] === CAT_WEEKDAY) c[M.dows[i]]++;
        const tot = c.reduce((a, b) => a + b, 0);
        if (!tot) continue;
        const mx = Math.max(...c);
        const main = c.indexOf(mx);
        if (tot - mx > 0) items.push(`${name(p)}: ${mx} of ${tot} weekdays on ${dayName(main)}.`);
      }
      break;
    case 'fair_share':
    case 'fair_holidays': {
      const cats = rule.type === 'fair_share' ? [0, 1] : [2];
      for (let p = 0; p < M.P; p++) {
        if (!M.people[p].inRoster) continue;
        const cnt = [0, 0, 0];
        for (const i of days(p)) cnt[M.cat[i]]++;
        for (const c of cats) {
          // Weekend days are judged in whole weekends when blocks are kept (2 or 3 weekends
          // against a share of 2.6 is as fair as it can be).
          const unit = c === CAT_WEEKEND && M.blockActive ? M.weekendUnit : 1;
          const dev = (cnt[c] - M.target[p][c]) / unit;
          if (Math.abs(dev) > 1) {
            items.push(unit > 1
              ? `${name(p)}: ${Math.round(cnt[c] / unit * 10) / 10} weekends, fair share ${(M.target[p][c] / unit).toFixed(1)}.`
              : `${name(p)}: ${cnt[c]} ${CATEGORY_NAMES[c].toLowerCase()} day${cnt[c] === 1 ? '' : 's'}, fair share ${M.target[p][c].toFixed(1)}.`);
          }
        }
      }
      break;
    }
    case 'weekend_gap': {
      const minDays = rule.params.minWeeks * 7;
      for (let p = 0; p < M.P; p++) {
        let last = -1, lastStart = -1;
        for (const i of days(p)) {
          const g = M.groupOf[i];
          if (g < 0 || g === last) continue;
          const s = M.groups[g][0];
          if (lastStart >= 0 && s - lastStart < minDays) items.push(`${name(p)}: weekends of ${fmt(M.days[lastStart])} and ${fmt(M.days[s])}.`);
          last = g; lastStart = s;
        }
      }
      break;
    }
    case 'max_in_window': {
      const { max, days: win } = rule.params;
      for (let p = 0; p < M.P; p++) {
        const idx = days(p);
        let lo = 0, flagged = -1;
        for (let hi = 0; hi < idx.length; hi++) {
          while (idx[hi] - idx[lo] >= win) lo++;
          if (hi - lo + 1 > max && idx[lo] > flagged) { items.push(`${name(p)}: ${hi - lo + 1} on-calls from ${fmt(M.days[idx[lo]])} to ${fmt(M.days[idx[hi]])}.`); flagged = idx[hi]; }
        }
      }
      break;
    }
    case 'leave_buffer':
      for (let p = 0; p < M.P; p++) for (const i of days(p)) if (M.buffer[p][i]) items.push(`${name(p)}: ${fmt(M.days[i])} is next to leave.`);
      break;
    case 'max_weekends_month':
      for (let p = 0; p < M.P; p++) {
        const per = new Map();
        let lastG = -1;
        for (const i of days(p)) {
          const g = M.groupOf[i];
          if (g < 0 || g === lastG) continue;
          lastG = g;
          const key = M.days[M.groups[g][0]].slice(0, 7);
          per.set(key, (per.get(key) || 0) + 1);
        }
        for (const [k, n] of per) if (n > rule.params.max) items.push(`${name(p)}: ${n} weekends starting in ${new Date(k + '-01T00:00:00Z').toLocaleString('en-AU', { month: 'long', year: 'numeric', timeZone: 'UTC' })}.`);
      }
      break;
    case 'person_avoid_days':
      if (rule.person != null) for (const i of days(rule.person)) if (rule.params.days.includes(M.dows[i])) items.push(`${name(rule.person)}: ${fmt(M.days[i])}.`);
      break;
    case 'person_prefer_days':
      if (rule.person != null) for (const i of days(rule.person)) if (M.cat[i] === CAT_WEEKDAY && !rule.params.days.includes(M.dows[i])) items.push(`${name(rule.person)}: ${fmt(M.days[i])}.`);
      break;
    default:
      break;
  }
  return items;
}

export function categoryOf(M, date) {
  const i = M.dayIndex.get(date);
  return i == null ? null : M.cat[i];
}
