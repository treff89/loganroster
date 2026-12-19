// Calendar feed (iCalendar) for subscribing in Outlook, Google or Apple Calendar.
//   GET /functions/v1/ics?t=<personal token>          that person's on-call days
//   GET /functions/v1/ics?t=<personal token>&all=1    everyone's on-call days
// The token is personal (shown on the Account page, can be reset there).
import { db, SITE_URL } from '../_shared/server.ts';

const esc = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const compact = (d: string) => d.replace(/-/g, '');
function nextDay(d: string) {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10);
}
// Fold lines longer than 75 octets (RFC 5545).
function fold(line: string) {
  const out: string[] = [];
  let s = line;
  while (s.length > 74) { out.push(s.slice(0, 74)); s = ' ' + s.slice(74); }
  out.push(s);
  return out.join('\r\n');
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const t = url.searchParams.get('t') || '';
  const all = url.searchParams.get('all') === '1';
  if (t.length < 20) return new Response('Not found', { status: 404 });
  const { data: feed } = await db.from('feeds').select('person_id').eq('token', t).maybeSingle();
  if (!feed) return new Response('Not found', { status: 404 });
  const { data: me } = await db.from('people').select('*').eq('id', feed.person_id).single();
  if (!me || me.status !== 'active') return new Response('Not found', { status: 404 });
  const [{ data: rows }, { data: people }, { data: settings }] = await Promise.all([
    db.from('assignments').select('date, slot, person_id').order('date').range(0, 4999),
    db.from('people').select('id, first_name, surname, mobile'),
    db.from('settings').select('published_version, published_at').eq('id', 1).single(),
  ]);
  const byId = new Map((people || []).map((p: any) => [p.id, p]));
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Logan Ortho Roster//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(all ? 'Logan Ortho on call' : `My on call (Logan Ortho)`)}`,
    'X-WR-TIMEZONE:Australia/Brisbane', 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', 'X-PUBLISHED-TTL:PT6H',
  ];
  for (const r of rows || []) {
    if (!r.person_id) continue;
    if (!all && r.person_id !== me.id) continue;
    const p: any = byId.get(r.person_id);
    const who = p ? `${p.first_name} ${p.surname}` : 'Unknown';
    lines.push('BEGIN:VEVENT',
      `UID:${r.date}-${r.slot}-${all ? 'all' : 'me'}@loganroster`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(r.date)}`,
      `DTEND;VALUE=DATE:${compact(nextDay(r.date))}`,
      fold(`SUMMARY:${esc(all ? `Ortho on call: ${who}` : 'Ortho on call')}`),
      fold(`DESCRIPTION:${esc(`${who}${p && p.mobile ? ' ' + p.mobile : ''}. Roster version ${settings?.published_version}. ${SITE_URL}`)}`),
      'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return new Response(lines.join('\r\n') + '\r\n', {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'max-age=900', 'Content-Disposition': 'inline; filename="logan-ortho-oncall.ics"' },
  });
});
