// Mailer: turns queued notification events into e-mails, retries failures, and reads YES/NO
// replies to swap requests from the roster mailbox. Woken by a database trigger on each new
// event and by pg_cron every minute.
import * as PDFLib from 'npm:pdf-lib@1.17.1';
import { db, json, cors, sendMail, plusAddress, SITE_URL, CRON_SECRET, name } from '../_shared/server.ts';
import { pollInbox } from '../_shared/inbox.ts';
// @ts-ignore shared plain JS modules (copied from js/lib at deploy time)
import { buildRosterData } from '../_shared/lib/roster-data.js';
// @ts-ignore
import { buildPdf } from '../_shared/lib/export-pdf.js';
// @ts-ignore
import { changeLines } from '../_shared/lib/export-txt.js';
// @ts-ignore
import { fmt, fmtRange, todayBrisbane, runs } from '../_shared/lib/dates.js';

const SIGN = '\n\nLogan Hospital Orthopaedics on-call roster\n' + SITE_URL;

async function loadRaw() {
  const [settings, people, holidays, assignments, leave, rules, swaps] = await Promise.all([
    db.from('settings').select('*').eq('id', 1).single(),
    db.from('people').select('*'),
    db.from('holidays').select('*').order('date'),
    db.from('assignments').select('*').order('date'),
    db.from('leave').select('*'),
    db.from('rules').select('*').order('position'),
    db.from('swaps').select('id, ref, proposer, counterpart, give, take, status, responded_at, applied_version').eq('status', 'approved'),
  ]);
  return {
    settings: settings.data, people: people.data || [], holidays: holidays.data || [], assignments: assignments.data || [],
    leave: leave.data || [], rules: rules.data || [], swaps: swaps.data || [], today: todayBrisbane(),
  };
}

async function admins() {
  const { data } = await db.from('people').select('*').eq('is_admin', true).eq('status', 'active');
  return data || [];
}

function datesText(dates: string[]) {
  return runs(dates).map(([a, b]: [string, string]) => (a === b ? fmt(a) : fmtRange(a, b))).join(', ');
}

// ------------------------------------------------------------------ event handlers

async function onRoster(ev: any) {
  const raw = await loadRaw();
  const data = buildRosterData(raw);
  const pdf = await buildPdf(PDFLib, data);
  const file = { filename: `Logan-Ortho-on-call-v${data.version}.pdf`, content: pdf, contentType: 'application/pdf' };
  const p = ev.payload;
  const changes = p.changes || [];
  const kind = p.kind;
  const subject = kind === 'publish'
    ? `On-call roster published: ${fmtRange(data.period.start, data.period.end)}`
    : kind === 'swap'
      ? `On-call roster update (version ${data.version}): ${p.summary || 'swap'}`
      : `On-call roster update (version ${data.version}): ${changes.length} change${changes.length === 1 ? '' : 's'}`;

  let intro: string;
  if (kind === 'publish') {
    intro = `The ${data.dept} on-call roster for registrars and PHOs, ${fmtRange(data.period.start, data.period.end)}, has been published.`;
  } else {
    const lines = changeLines(changes).map((l: string) => `- ${l}`).join('\n');
    const why = kind === 'swap' ? `${p.summary}, agreed by both.` : (p.summary ? `Note from the admin: ${p.summary}` : '');
    intro = `The on-call roster has been updated (version ${data.version}).\n\nChanges:\n${lines}${why ? `\n\n${why}` : ''}`;
  }
  const today = todayBrisbane();

  const recipients = new Map<string, any>();
  for (const person of raw.people) {
    if (person.status === 'active' && person.email) recipients.set(String(person.email).toLowerCase(), person);
  }
  const { data: dist } = await db.from('distribution').select('*').eq('active', true);
  for (const d of dist || []) if (!recipients.has(String(d.email).toLowerCase())) recipients.set(String(d.email).toLowerCase(), null);

  let failures = 0;
  for (const [email, person] of recipients) {
    let mine = '';
    if (person && person.in_roster) {
      const dates = data.rows.filter((r: any) => r.date >= today && r.ids.includes(person.id)).map((r: any) => r.date);
      const touched = changes.filter((c: any) => c.to === person.id || c.from === person.id);
      if (kind !== 'publish' && touched.length) {
        const gained = touched.filter((c: any) => c.to === person.id).map((c: any) => c.date).sort();
        const lost = touched.filter((c: any) => c.from === person.id).map((c: any) => c.date).sort();
        const bits = [gained.length ? `you are now on call ${datesText(gained)}` : '', lost.length ? `you are no longer on call ${datesText(lost)}` : ''].filter(Boolean);
        mine += `\n\nFor you: ${bits.join('; ')}.`;
      }
      mine += dates.length
        ? `\n\nYour on-call dates from today (${dates.length}): ${datesText(dates)}.`
        : '\n\nYou have no on-call dates from today.';
    }
    const text = `Hello${person ? ' ' + person.first_name : ''},\n\n${intro}${mine}\n\nThe full roster is attached as a PDF. You can also see it, download it as text or Excel, book leave and arrange swaps at ${SITE_URL}${kind === 'publish' && person ? '\n\nTip: on the website, Your account has a live calendar feed. Subscribe once in Google, Apple or Outlook calendar and your on-call days stay up to date after every swap.' : ''}\n\nLogan Hospital Orthopaedics on-call roster`;
    const ok = await sendMail({ kind: `roster.${kind}`, to: email, subject, text, attachments: [file] });
    if (!ok) failures++;
  }
  if (failures) throw new Error(`${failures} of ${recipients.size} roster e-mails failed (see outbox)`);
}

async function swapRow(id: string) {
  const { data } = await db.from('swaps').select('*').eq('id', id).single();
  const { data: ppl } = await db.from('people').select('*').in('id', [data.proposer, data.counterpart]);
  const by = new Map((ppl || []).map((x: any) => [x.id, x]));
  return { sw: data, prop: by.get(data.proposer), cp: by.get(data.counterpart) };
}

function swapLines(sw: any, prop: any, cp: any, forCounterpart: boolean) {
  const lines: string[] = [];
  if (sw.give.length) lines.push(`${forCounterpart ? 'You would take' : `${cp.first_name} would take`}: ${sw.give.map((d: string) => fmt(d)).join(', ')} (from ${forCounterpart ? prop.first_name : 'you'})`);
  if (sw.take.length) lines.push(`${forCounterpart ? `${prop.first_name} would take` : 'You would take'}: ${sw.take.map((d: string) => fmt(d)).join(', ')} (from ${forCounterpart ? 'you' : cp.first_name})`);
  return lines.join('\n');
}

async function onSwapRequest(ev: any) {
  const { sw, prop, cp } = await swapRow(ev.payload.swap_id);
  if (sw.status !== 'pending') return;
  const link = (a: string) => `${SITE_URL}?swap=${sw.token}&a=${a}`;
  await sendMail({
    kind: 'swap.request', to: cp.email, replyTo: plusAddress(`swap-${sw.token}`),
    subject: `Swap request ${sw.ref} from ${name(prop)}`,
    text: `Hello ${cp.first_name},\n\n${name(prop)} has asked to swap on-call with you.\n\n${swapLines(sw, prop, cp, true)}`
      + (sw.message ? `\n\nMessage from ${prop.first_name}: ${sw.message}` : '')
      + `\n\nTo accept, reply to this e-mail with YES. To decline, reply NO.\nOr use a link:\nAccept: ${link('yes')}\nDecline: ${link('no')}\n\nYou can also answer on the website under Swaps. Once accepted, the roster is updated and sent to everyone.${SIGN}`,
  });
  await sendMail({
    kind: 'swap.sent', to: prop.email,
    subject: `Swap request ${sw.ref} sent to ${name(cp)}`,
    text: `Hello ${prop.first_name},\n\nYour swap request has been sent to ${name(cp)}.\n\n${swapLines(sw, prop, cp, false)}\n\nYou will get an e-mail when ${cp.first_name} answers. You can cancel it on the website under Swaps until then.${SIGN}`,
  });
}

async function onSwapResult(ev: any) {
  const { sw, prop, cp } = await swapRow(ev.payload.swap_id);
  const what: Record<string, string> = {
    declined: `${name(cp)} declined swap ${sw.ref}. The roster is unchanged.`,
    cancelled: `${name(prop)} cancelled swap ${sw.ref}. The roster is unchanged.`,
    failed: `Swap ${sw.ref} could not be made: ${sw.fail_reason || 'the roster changed'}. The roster is unchanged.`,
    expired: `Swap ${sw.ref} expired: ${sw.fail_reason || ''}`,
    approved: `Swap ${sw.ref} was approved.`,
  };
  const msg = what[sw.status] || `Swap ${sw.ref} is now ${sw.status}.`;
  for (const p of [prop, cp]) {
    await sendMail({ kind: `swap.${sw.status}`, to: p.email, subject: `Swap ${sw.ref}: ${sw.status}`, text: `Hello ${p.first_name},\n\n${msg}\n\n${swapLines(sw, prop, cp, p.id === cp.id)}${SIGN}` });
  }
}

async function onSwapAdmin(ev: any) {
  const { sw, prop, cp } = await swapRow(ev.payload.swap_id);
  for (const a of await admins()) {
    await sendMail({
      kind: 'swap.admin', to: a.email, subject: `Swap ${sw.ref} needs your approval`,
      text: `Hello ${a.first_name},\n\n${name(prop)} and ${name(cp)} have agreed a swap that needs admin approval:\n\n${swapLines(sw, prop, cp, true).replace(/^You would take/m, `${cp.first_name} would take`).replace(/\(from you\)/, `(from ${cp.first_name})`)}\n\nApprove or decline it on the website under Swaps.${SIGN}`,
    });
  }
}

async function onLeaveRequest(ev: any) {
  const { data: l } = await db.from('leave').select('*').eq('id', ev.payload.leave_id).maybeSingle();
  if (!l) return;
  const { data: p } = await db.from('people').select('*').eq('id', l.person_id).single();
  for (const a of await admins()) {
    await sendMail({
      kind: 'leave.request', to: a.email, subject: `Leave request needs a decision: ${name(p)}`,
      text: `Hello ${a.first_name},\n\n${name(p)} has asked for ${l.kind.toLowerCase()} ${fmtRange(l.start_date, l.end_date)}, which would exceed the limit on people off at once or clashes with their on-call. Approve or decline it on the website under Admin, Leave.${l.note ? `\n\nNote: ${l.note}` : ''}${SIGN}`,
    });
  }
}

async function onLeaveDecision(ev: any) {
  const { data: l } = await db.from('leave').select('*').eq('id', ev.payload.leave_id).maybeSingle();
  if (!l) return;
  const { data: p } = await db.from('people').select('*').eq('id', l.person_id).single();
  await sendMail({
    kind: 'leave.decision', to: p.email, subject: `Leave ${l.status}: ${fmtRange(l.start_date, l.end_date)}`,
    text: `Hello ${p.first_name},\n\nYour ${l.kind.toLowerCase()} request for ${fmtRange(l.start_date, l.end_date)} has been ${l.status}.${l.decision_note ? `\n\n${l.decision_note}` : ''}${SIGN}`,
  });
}

async function onAccountPending(ev: any) {
  const { data: p } = await db.from('people').select('*').eq('id', ev.payload.person_id).maybeSingle();
  if (!p || p.status !== 'pending') return;
  for (const a of await admins()) {
    await sendMail({
      kind: 'account.pending', to: a.email, subject: `New roster account to approve: ${name(p)}`,
      text: `Hello ${a.first_name},\n\n${name(p)} (${p.email}) has registered for the roster. Approve or remove them on the website under Admin, People.${SIGN}`,
    });
  }
}

async function onAccountApproved(ev: any) {
  const { data: p } = await db.from('people').select('*').eq('id', ev.payload.person_id).maybeSingle();
  if (!p) return;
  await sendMail({
    kind: 'account.approved', to: p.email, subject: 'Your roster account is approved',
    text: `Hello ${p.first_name},\n\nYour account on the ${'Logan Hospital Orthopaedics'} on-call roster has been approved. Sign in at ${SITE_URL} to see the roster, book leave and arrange swaps.${SIGN.replace('\n' + SITE_URL, '')}`,
  });
}

const HANDLERS: Record<string, (ev: any) => Promise<void>> = {
  roster: onRoster,
  swap_request: onSwapRequest,
  swap_result: onSwapResult,
  swap_admin: onSwapAdmin,
  leave_request: onLeaveRequest,
  leave_decision: onLeaveDecision,
  account_pending: onAccountPending,
  account_approved: onAccountApproved,
};

async function processEvents() {
  const done: number[] = [];
  for (let round = 0; round < 5; round++) {
    const { data: evs, error } = await db.rpc('claim_events', { p_limit: 10 });
    if (error) throw error;
    if (!evs || !evs.length) break;
    for (const ev of evs) {
      try {
        const h = HANDLERS[ev.kind];
        if (h) await h(ev);
        await db.from('events').update({ status: 'done', processed_at: new Date().toISOString(), error: null }).eq('id', ev.id);
        done.push(ev.id);
      } catch (e) {
        await db.from('events').update({ status: 'error', error: String((e as Error).message || e).slice(0, 500) }).eq('id', ev.id);
      }
    }
  }
  return done;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (!CRON_SECRET || req.headers.get('x-cron-secret') !== CRON_SECRET) return json({ error: 'forbidden' }, 403);
  const body = await req.json().catch(() => ({}));
  const out: any = {};
  try {
    out.events = await processEvents();
  } catch (e) {
    out.eventError = String(e);
  }
  // Only open the mailbox while a swap is waiting for an answer.
  const { count } = await db.from('swaps').select('id', { count: 'exact', head: true }).eq('status', 'pending');
  if ((body.reason === 'cron' && (count || 0) > 0) || body.reason === 'inbox') {
    try {
      out.inbox = await pollInbox();
    } catch (e) {
      out.inboxError = String(e);
    }
  }
  return json(out);
});
