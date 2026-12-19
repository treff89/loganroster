-- Server-side logic: leave booking, drafts and publishing, swaps, notification events.

create schema if not exists private;
create table if not exists private.config (key text primary key, value text not null);
revoke all on schema private from anon, authenticated;

-- Notification events: processed by the "mailer" edge function, which composes and sends
-- the e-mails and logs each one in outbox.
create table if not exists events (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued' check (status in ('queued', 'processing', 'done', 'error')),
  tries int not null default 0,
  error text,
  processed_at timestamptz
);
alter table events enable row level security;
drop policy if exists admin_all on events;
create policy admin_all on events for all using (is_admin()) with check (is_admin());
revoke all on events from anon;

drop policy if exists auth_admin_read on verified_sessions;
create policy auth_admin_read on verified_sessions for select to supabase_auth_admin using (true);

create extension if not exists pg_net;

create or replace function kick_mailer() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare
  url text := (select value from private.config where key = 'mailer_url');
  secret text := (select value from private.config where key = 'cron_secret');
begin
  if url is not null then
    perform net.http_post(url := url, body := jsonb_build_object('reason', 'event', 'id', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', secret),
      timeout_milliseconds := 2000);
  end if;
  return new;
exception when others then
  return new; -- never block the transaction on the wake-up call; cron retries
end $$;

drop trigger if exists events_kick on events;
create trigger events_kick after insert on events for each row execute function kick_mailer();

create or replace function emit(p_kind text, p_payload jsonb) returns void
language sql security definer set search_path = public as $$
  insert into events (kind, payload) values (p_kind, p_payload)
$$;
revoke execute on function emit(text, jsonb) from anon, authenticated, public;

-- ------------------------------------------------------------------ leave

create or replace function max_off() returns int
language sql stable security definer set search_path = public as $$
  select coalesce((select (params ->> 'max')::int from rules where type = 'max_off' and enabled order by position limit 1), 1000)
$$;

-- Days in [s, e] on which the cap of people off would be exceeded by adding one more,
-- with the names of those already off (in booking order).
create or replace function leave_conflicts(p_start date, p_end date, p_person uuid)
returns table (day date, names text[])
language sql stable security definer set search_path = public as $$
  with days as (select generate_series(p_start, p_end, interval '1 day')::date as day),
  off as (
    select d.day, array_agg(pname(l.person_id) order by l.created_at) as names, count(distinct l.person_id) as n
    from days d
    join leave l on d.day between l.start_date and l.end_date
    join people pp on pp.id = l.person_id and pp.in_roster and pp.status in ('active', 'invited')
    where l.status in ('approved', 'pending') and l.person_id <> p_person
    group by d.day
  )
  select day, names from off where n >= max_off() order by day
$$;

create or replace function book_leave(p_start date, p_end date, p_kind text default 'Leave', p_note text default null,
  p_person uuid default null, p_force boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller people := me();
  target people;
  admin boolean := is_admin();
  full_days jsonb;
  oncall jsonb;
  own_overlap int;
  st text := 'approved';
  new_id uuid;
  s settings;
begin
  select * into s from settings where id = 1;
  if not is_member() then raise exception 'Not signed in'; end if;
  if p_person is null or p_person = caller.id then target := caller;
  elsif admin then select * into target from people where id = p_person;
  else raise exception 'Only the admin can book leave for someone else';
  end if;
  if target.id is null then raise exception 'Unknown person'; end if;
  if p_end < p_start then raise exception 'The end date is before the start date'; end if;
  if not admin and p_start < today_bne() then raise exception 'Leave cannot start in the past'; end if;
  if p_end - p_start > 366 then raise exception 'That range is too long'; end if;

  -- First come, first served: serialise all bookings.
  perform pg_advisory_xact_lock(4242);

  select count(*) into own_overlap from leave
   where person_id = target.id and status in ('approved', 'pending') and start_date <= p_end and end_date >= p_start;
  if own_overlap > 0 then
    return jsonb_build_object('ok', false, 'error', 'This overlaps leave already booked for ' || person_name(target) || '.');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('date', day, 'names', names)), '[]'::jsonb) into full_days
    from leave_conflicts(p_start, p_end, target.id);
  select coalesce(jsonb_agg(distinct a.date), '[]'::jsonb) into oncall
    from assignments a where a.person_id = target.id and a.date between p_start and p_end and a.date >= today_bne()
     and s.published_version > 0;

  if (jsonb_array_length(full_days) > 0 or jsonb_array_length(oncall) > 0) then
    if not p_force then
      return jsonb_build_object('ok', false, 'full', full_days, 'oncall', oncall, 'max', max_off());
    end if;
    st := case when admin then 'approved' else 'pending' end;
  end if;

  insert into leave (person_id, start_date, end_date, kind, note, status, created_by, decided_by)
  values (target.id, p_start, p_end, coalesce(nullif(p_kind, ''), 'Leave'), p_note, st, caller.id, case when st = 'approved' and admin and p_force then caller.id end)
  returning id into new_id;

  perform log_audit('leave.book',
    person_name(target) || ': ' || p_kind || ' ' || fmt_date(p_start) || case when p_end <> p_start then ' to ' || fmt_date(p_end) else '' end
      || case when st = 'pending' then ' (request, needs admin approval)' when p_force and admin then ' (admin override)' else '' end,
    jsonb_build_object('leave_id', new_id, 'full', full_days, 'oncall', oncall));
  if st = 'pending' then
    perform emit('leave_request', jsonb_build_object('leave_id', new_id));
  end if;
  return jsonb_build_object('ok', true, 'id', new_id, 'status', st, 'full', full_days, 'oncall', oncall);
end $$;

create or replace function cancel_leave(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  l leave;
  caller people := me();
begin
  if not is_member() then raise exception 'Not signed in'; end if;
  select * into l from leave where id = p_id;
  if l.id is null then raise exception 'Leave not found'; end if;
  if not is_admin() then
    if l.person_id <> caller.id then raise exception 'You can only cancel your own leave'; end if;
    if l.end_date < today_bne() then raise exception 'Past leave cannot be cancelled'; end if;
  end if;
  delete from leave where id = p_id;
  perform log_audit('leave.cancel', pname(l.person_id) || ': cancelled ' || l.kind || ' ' || fmt_date(l.start_date)
    || case when l.end_date <> l.start_date then ' to ' || fmt_date(l.end_date) else '' end, to_jsonb(l));
end $$;

create or replace function decide_leave(p_id uuid, p_approve boolean) returns void
language plpgsql security definer set search_path = public as $$
declare l leave;
begin
  if not is_admin() then raise exception 'Admin only'; end if;
  update leave set status = case when p_approve then 'approved' else 'declined' end, decided_by = (me()).id
   where id = p_id returning * into l;
  if l.id is null then raise exception 'Leave not found'; end if;
  perform log_audit('leave.decide', pname(l.person_id) || ': ' || l.kind || ' ' || fmt_date(l.start_date)
    || case when l.end_date <> l.start_date then ' to ' || fmt_date(l.end_date) else '' end
    || case when p_approve then ' approved' else ' declined' end, to_jsonb(l));
  perform emit('leave_decision', jsonb_build_object('leave_id', l.id));
end $$;

-- ------------------------------------------------------------------ draft and publishing

create or replace function save_draft(p_rows jsonb, p_report jsonb default null, p_note text default null) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not is_admin() then raise exception 'Admin only'; end if;
  delete from draft where true;
  insert into draft (date, slot, person_id, pinned)
  select (r ->> 'date')::date, coalesce((r ->> 'slot')::int, 0), nullif(r ->> 'person_id', '')::uuid, coalesce((r ->> 'pinned')::boolean, false)
  from jsonb_array_elements(p_rows) r;
  get diagnostics n = row_count;
  update settings set draft_updated_at = now(), draft_report = p_report, draft_note = p_note,
    draft_base_version = published_version where id = 1;
  perform log_audit('draft.save', 'Saved working roster' || coalesce(' (' || p_note || ')', ''), jsonb_build_object('rows', n));
  return n;
end $$;

create or replace function discard_draft() returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin only'; end if;
  delete from draft where true;
  insert into draft (date, slot, person_id) select date, slot, person_id from assignments;
  update settings set draft_updated_at = now(), draft_report = null, draft_note = null, draft_base_version = published_version where id = 1;
  perform log_audit('draft.discard', 'Discarded unpublished changes');
end $$;

-- Changes between the working copy and the published roster.
create or replace function draft_changes() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('date', coalesce(d.date, a.date), 'slot', coalesce(d.slot, a.slot),
      'from', a.person_id, 'to', d.person_id, 'from_name', case when a.person_id is null then null else pname(a.person_id) end,
      'to_name', case when d.person_id is null then null else pname(d.person_id) end)
    order by coalesce(d.date, a.date), coalesce(d.slot, a.slot)), '[]'::jsonb)
  from draft d full join assignments a on a.date = d.date and a.slot = d.slot
  where d.person_id is distinct from a.person_id
$$;

create or replace function publish_draft(p_summary text default null, p_notify boolean default true) returns int
language plpgsql security definer set search_path = public as $$
declare
  ch jsonb;
  v int;
  k text;
  caller people := me();
begin
  if not is_admin() then raise exception 'Admin only'; end if;
  perform pg_advisory_xact_lock(4243);
  if not exists (select 1 from draft) then raise exception 'There is no working roster to publish'; end if;
  ch := draft_changes();
  if jsonb_array_length(ch) = 0 and (select published_version from settings) > 0 then
    raise exception 'No changes to publish';
  end if;
  v := (select published_version from settings) + 1;
  k := case when v = 1 then 'publish' else 'update' end;

  delete from assignments where true;
  insert into assignments (date, slot, person_id, source) select date, slot, person_id, case when pinned then 'manual' else 'auto' end from draft;
  update settings set published_version = v, published_at = now(), draft_base_version = v where id = 1;
  insert into publications (version, published_by, kind, summary, changes)
  values (v, caller.id, k, p_summary, case when k = 'publish' then '[]'::jsonb else ch end);

  -- Pending swaps that touch a changed date can no longer be applied as proposed.
  update swaps sw set status = 'failed', fail_reason = 'The roster changed on one of the swap dates before it was approved.'
   where sw.status in ('pending', 'awaiting_admin')
     and exists (select 1 from jsonb_array_elements(ch) c where (c ->> 'date')::date = any (sw.give || sw.take));

  perform log_audit(case when k = 'publish' then 'roster.publish' else 'roster.update' end,
    case when k = 'publish' then 'Published the roster (version 1)' else 'Published roster update (version ' || v || ', ' || jsonb_array_length(ch) || ' change' || case when jsonb_array_length(ch) = 1 then '' else 's' end || ')' end
      || coalesce(': ' || p_summary, ''),
    jsonb_build_object('version', v, 'changes', ch, 'notify', p_notify));
  if p_notify then
    perform emit('roster', jsonb_build_object('version', v, 'kind', k, 'summary', p_summary, 'changes', ch));
  end if;
  return v;
end $$;

-- Admin: correct the record for a day (past or future) and publish it straight away.
create or replace function admin_set_day(p_date date, p_slot int, p_person uuid, p_reason text, p_notify boolean default true) returns int
language plpgsql security definer set search_path = public as $$
declare
  old_p uuid;
  v int;
  ch jsonb;
begin
  if not is_admin() then raise exception 'Admin only'; end if;
  select person_id into old_p from assignments where date = p_date and slot = p_slot;
  if old_p is not distinct from p_person then raise exception 'No change'; end if;
  insert into assignments (date, slot, person_id, source) values (p_date, p_slot, p_person, 'manual')
    on conflict (date, slot) do update set person_id = excluded.person_id, source = 'manual';
  insert into draft (date, slot, person_id, pinned) values (p_date, p_slot, p_person, true)
    on conflict (date, slot) do update set person_id = excluded.person_id, pinned = true;
  v := (select published_version from settings) + 1;
  update settings set published_version = v, published_at = now() where id = 1;
  ch := jsonb_build_array(jsonb_build_object('date', p_date, 'slot', p_slot, 'from', old_p, 'to', p_person,
    'from_name', case when old_p is null then null else pname(old_p) end, 'to_name', case when p_person is null then null else pname(p_person) end));
  insert into publications (version, published_by, kind, summary, changes) values (v, (me()).id, 'admin', p_reason, ch);
  perform log_audit('roster.edit', fmt_date(p_date) || ': ' || pname(old_p) || ' to ' || pname(p_person) || coalesce(' (' || p_reason || ')', ''),
    jsonb_build_object('version', v, 'changes', ch));
  if p_notify then
    perform emit('roster', jsonb_build_object('version', v, 'kind', 'admin', 'summary', p_reason, 'changes', ch));
  end if;
  return v;
end $$;

-- ------------------------------------------------------------------ swaps

create or replace function swap_problems(sw swaps) returns text
language plpgsql stable security definer set search_path = public as $$
declare
  d date;
  prop people;
  cp people;
begin
  select * into prop from people where id = sw.proposer;
  select * into cp from people where id = sw.counterpart;
  foreach d in array sw.give loop
    if d < today_bne() then return fmt_date(d) || ' has already passed.'; end if;
    if not exists (select 1 from assignments where date = d and person_id = sw.proposer) then
      return person_name(prop) || ' is no longer on call on ' || fmt_date(d) || '.'; end if;
    if exists (select 1 from assignments where date = d and person_id = sw.counterpart) then
      return person_name(cp) || ' is already on call on ' || fmt_date(d) || '.'; end if;
    if exists (select 1 from leave where person_id = sw.counterpart and status = 'approved' and d between start_date and end_date) then
      return person_name(cp) || ' is on leave on ' || fmt_date(d) || '.'; end if;
    if (cp.start_date is not null and d < cp.start_date) or (cp.end_date is not null and d > cp.end_date) then
      return person_name(cp) || ' is not on the roster on ' || fmt_date(d) || '.'; end if;
  end loop;
  foreach d in array sw.take loop
    if d < today_bne() then return fmt_date(d) || ' has already passed.'; end if;
    if not exists (select 1 from assignments where date = d and person_id = sw.counterpart) then
      return person_name(cp) || ' is no longer on call on ' || fmt_date(d) || '.'; end if;
    if exists (select 1 from assignments where date = d and person_id = sw.proposer) then
      return person_name(prop) || ' is already on call on ' || fmt_date(d) || '.'; end if;
    if exists (select 1 from leave where person_id = sw.proposer and status = 'approved' and d between start_date and end_date) then
      return person_name(prop) || ' is on leave on ' || fmt_date(d) || '.'; end if;
    if (prop.start_date is not null and d < prop.start_date) or (prop.end_date is not null and d > prop.end_date) then
      return person_name(prop) || ' is not on the roster on ' || fmt_date(d) || '.'; end if;
  end loop;
  return null;
end $$;

create or replace function propose_swap(p_counterpart uuid, p_give date[], p_take date[], p_message text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller people := me();
  cp people;
  sw swaps;
  prob text;
begin
  if not is_member() then raise exception 'Not signed in'; end if;
  if (select published_version from settings) = 0 then raise exception 'Swaps open once the roster is published'; end if;
  select * into cp from people where id = p_counterpart;
  if cp.id is null or cp.status <> 'active' or not cp.in_roster then raise exception 'Choose a registered colleague on the roster'; end if;
  if cp.id = caller.id then raise exception 'You cannot swap with yourself'; end if;
  if coalesce(array_length(p_give, 1), 0) + coalesce(array_length(p_take, 1), 0) = 0 then raise exception 'Choose at least one date'; end if;
  sw.proposer := caller.id; sw.counterpart := cp.id;
  sw.give := (select coalesce(array_agg(distinct x order by x), '{}') from unnest(coalesce(p_give, '{}')) x);
  sw.take := (select coalesce(array_agg(distinct x order by x), '{}') from unnest(coalesce(p_take, '{}')) x);
  prob := swap_problems(sw);
  if prob is not null then raise exception '%', prob; end if;
  insert into swaps (proposer, counterpart, give, take, message) values (sw.proposer, sw.counterpart, sw.give, sw.take, nullif(trim(p_message), ''))
    returning * into sw;
  perform log_audit('swap.propose', person_name(caller) || ' proposed swap ' || sw.ref || ' with ' || person_name(cp), jsonb_build_object('swap_id', sw.id));
  perform emit('swap_request', jsonb_build_object('swap_id', sw.id));
  return jsonb_build_object('id', sw.id, 'ref', sw.ref);
end $$;

create or replace function apply_swap_decision(p_id uuid, p_approve boolean, p_via text, p_decider uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  sw swaps;
  prob text;
  v int;
  ch jsonb := '[]'::jsonb;
  d date;
  needs_admin boolean := (select swap_needs_admin from settings);
  decider_admin boolean := coalesce((select is_admin from people where id = p_decider), false);
begin
  perform pg_advisory_xact_lock(4243);
  select * into sw from swaps where id = p_id for update;
  if sw.id is null then raise exception 'Swap not found'; end if;
  if sw.status not in ('pending', 'awaiting_admin') then
    return jsonb_build_object('ok', false, 'status', sw.status, 'message', 'This swap is already ' || sw.status || '.');
  end if;
  if sw.status = 'awaiting_admin' and not decider_admin then
    return jsonb_build_object('ok', false, 'status', sw.status, 'message', 'This swap is waiting for the admin.');
  end if;

  if not p_approve then
    update swaps set status = 'declined', responded_at = now(), responded_via = p_via, decided_by = p_decider where id = sw.id;
    insert into audit (actor, action, summary, detail) values (p_decider, 'swap.decline',
      pname(p_decider) || ' declined swap ' || sw.ref || ' (' || p_via || ')', jsonb_build_object('swap_id', sw.id));
    perform emit('swap_result', jsonb_build_object('swap_id', sw.id));
    return jsonb_build_object('ok', true, 'status', 'declined', 'message', 'Swap ' || sw.ref || ' declined.');
  end if;

  if needs_admin and sw.status = 'pending' and not decider_admin then
    update swaps set status = 'awaiting_admin', responded_at = now(), responded_via = p_via where id = sw.id;
    insert into audit (actor, action, summary, detail) values (p_decider, 'swap.accept',
      pname(p_decider) || ' accepted swap ' || sw.ref || '; waiting for admin approval', jsonb_build_object('swap_id', sw.id));
    perform emit('swap_admin', jsonb_build_object('swap_id', sw.id));
    return jsonb_build_object('ok', true, 'status', 'awaiting_admin', 'message', 'Accepted. The admin will confirm the swap.');
  end if;

  prob := swap_problems(sw);
  if prob is not null then
    update swaps set status = 'failed', fail_reason = prob, responded_at = now(), responded_via = p_via where id = sw.id;
    perform emit('swap_result', jsonb_build_object('swap_id', sw.id));
    return jsonb_build_object('ok', false, 'status', 'failed', 'message', 'The swap could not be made: ' || prob);
  end if;

  foreach d in array sw.give loop
    ch := ch || jsonb_build_object('date', d, 'from', sw.proposer, 'to', sw.counterpart, 'from_name', pname(sw.proposer), 'to_name', pname(sw.counterpart));
    update assignments set person_id = sw.counterpart, source = 'swap' where date = d and person_id = sw.proposer;
    update draft set person_id = sw.counterpart where date = d and person_id = sw.proposer;
  end loop;
  foreach d in array sw.take loop
    ch := ch || jsonb_build_object('date', d, 'from', sw.counterpart, 'to', sw.proposer, 'from_name', pname(sw.counterpart), 'to_name', pname(sw.proposer));
    update assignments set person_id = sw.proposer, source = 'swap' where date = d and person_id = sw.counterpart;
    update draft set person_id = sw.proposer where date = d and person_id = sw.counterpart;
  end loop;
  v := (select published_version from settings) + 1;
  update settings set published_version = v, published_at = now() where id = 1;
  insert into publications (version, published_by, kind, summary, changes)
  values (v, p_decider, 'swap', 'Swap ' || sw.ref || ' between ' || pname(sw.proposer) || ' and ' || pname(sw.counterpart), ch);
  update swaps set status = 'approved', responded_at = coalesce(responded_at, now()), responded_via = coalesce(responded_via, p_via),
    decided_by = p_decider, applied_version = v where id = sw.id;
  insert into audit (actor, action, summary, detail) values (p_decider, 'swap.approve',
    'Swap ' || sw.ref || ' approved (' || p_via || '): ' || pname(sw.proposer) || ' and ' || pname(sw.counterpart),
    jsonb_build_object('swap_id', sw.id, 'version', v, 'changes', ch));
  perform emit('roster', jsonb_build_object('version', v, 'kind', 'swap', 'swap_id', sw.id, 'changes', ch,
    'summary', 'Swap ' || sw.ref || ' between ' || pname(sw.proposer) || ' and ' || pname(sw.counterpart)));
  return jsonb_build_object('ok', true, 'status', 'approved', 'version', v, 'message', 'Swap ' || sw.ref || ' approved. The roster has been updated and e-mailed.');
end $$;
revoke execute on function apply_swap_decision(uuid, boolean, text, uuid) from anon, authenticated, public;

create or replace function respond_swap(p_id uuid, p_approve boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  sw swaps;
  caller people := me();
begin
  if not is_member() then raise exception 'Not signed in'; end if;
  select * into sw from swaps where id = p_id;
  if sw.id is null then raise exception 'Swap not found'; end if;
  if sw.status = 'awaiting_admin' then
    if not is_admin() then raise exception 'Waiting for the admin'; end if;
  elsif sw.counterpart <> caller.id and not (is_admin() and sw.status = 'pending') then
    raise exception 'Only % can answer this swap', pname(sw.counterpart);
  end if;
  return apply_swap_decision(p_id, p_approve, 'website', caller.id);
end $$;

-- Answer from the e-mailed link (no sign-in; the token is the secret).
create or replace function respond_swap_token(p_token text, p_approve boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sw swaps;
begin
  select * into sw from swaps where token = p_token;
  if sw.id is null or length(p_token) < 20 then
    return jsonb_build_object('ok', false, 'message', 'This link is not valid.');
  end if;
  return apply_swap_decision(sw.id, p_approve, 'e-mail link', sw.counterpart);
end $$;
grant execute on function respond_swap_token(text, boolean) to anon, authenticated;

-- Details for the e-mailed link page.
create or replace function swap_by_token(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('ref', ref, 'status', status, 'proposer', pname(proposer), 'counterpart', pname(counterpart),
    'give', give, 'take', take, 'message', message, 'fail_reason', fail_reason)
  from swaps where token = p_token and length(p_token) >= 20
$$;
grant execute on function swap_by_token(text) to anon, authenticated;

create or replace function cancel_swap(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare sw swaps;
begin
  if not is_member() then raise exception 'Not signed in'; end if;
  select * into sw from swaps where id = p_id;
  if sw.id is null then raise exception 'Swap not found'; end if;
  if sw.proposer <> (me()).id and not is_admin() then raise exception 'Only the person who proposed it can cancel'; end if;
  if sw.status not in ('pending', 'awaiting_admin') then raise exception 'This swap is already %', sw.status; end if;
  update swaps set status = 'cancelled', responded_at = now() where id = sw.id;
  perform log_audit('swap.cancel', pname(sw.proposer) || ' cancelled swap ' || sw.ref, jsonb_build_object('swap_id', sw.id));
  perform emit('swap_result', jsonb_build_object('swap_id', sw.id));
end $$;

-- Daily housekeeping (pg_cron).
create or replace function housekeeping() returns void
language plpgsql security definer set search_path = public as $$
begin
  update swaps set status = 'expired', fail_reason = 'A swap date passed before it was answered.'
   where status in ('pending', 'awaiting_admin') and exists (select 1 from unnest(give || take) d where d < today_bne());
  delete from email_codes where expires_at < now() - interval '1 day';
  delete from verified_sessions where expires_at < now();
  delete from events where status = 'done' and processed_at < now() - interval '180 days';
end $$;

-- ------------------------------------------------------------------ account approval e-mails

create or replace function on_person_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'pending' and new.status = 'active' then
    perform emit('account_approved', jsonb_build_object('person_id', new.id));
  end if;
  return new;
end $$;
drop trigger if exists person_status on people;
create trigger person_status after update of status on people for each row execute function on_person_status();

-- New self-registrations: let the admin know.
create or replace function on_person_pending() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'pending' then
    perform emit('account_pending', jsonb_build_object('person_id', new.id));
  end if;
  return new;
end $$;
drop trigger if exists person_pending on people;
create trigger person_pending after insert on people for each row execute function on_person_pending();

-- Execute grants for the client-callable functions.
grant execute on function book_leave(date, date, text, text, uuid, boolean), cancel_leave(uuid), decide_leave(uuid, boolean),
  save_draft(jsonb, jsonb, text), discard_draft(), draft_changes(), publish_draft(text, boolean), admin_set_day(date, int, uuid, text, boolean),
  propose_swap(uuid, date[], date[], text), respond_swap(uuid, boolean), cancel_swap(uuid), complete_profile(text, text, text),
  leave_conflicts(date, date, uuid), max_off(), is_member(), is_admin(), mfa_ok()
  to authenticated;

-- Nothing in public is callable anonymously except the e-mailed swap link functions.
revoke execute on all functions in schema public from anon, public;
grant execute on function respond_swap_token(text, boolean), swap_by_token(text) to anon;
revoke execute on function housekeeping(), emit(text, jsonb), apply_swap_decision(uuid, boolean, text, uuid), kick_mailer(),
  on_auth_user(), on_person_status(), on_person_pending(), audit_row() from authenticated;
grant execute on function custom_access_token_hook(jsonb) to supabase_auth_admin;
