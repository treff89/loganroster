-- Leave opening date with a requests window and rotating priority for clashes; calendar feeds.

alter table settings add column if not exists leave_opens_at timestamptz;
alter table settings add column if not exists ballot_closes_at timestamptz;
alter table settings add column if not exists ballot_resolved_at timestamptz;
alter table settings add column if not exists priority_order uuid[] not null default '{}';

alter table leave drop constraint if exists leave_status_check;
alter table leave add constraint leave_status_check check (status in ('approved', 'pending', 'declined', 'ballot'));
alter table leave add column if not exists decision_note text;

-- Personal calendar feed tokens (not readable by other members).
create table if not exists feeds (
  person_id uuid primary key references people(id) on delete cascade,
  token text not null unique default encode(gen_random_bytes(18), 'hex'),
  created_at timestamptz not null default now()
);
alter table feeds enable row level security;
revoke all on feeds from anon, authenticated;

create or replace function my_feed_token(p_reset boolean default false) returns text
language plpgsql security definer set search_path = public as $$
declare
  pid uuid := (me()).id;
  t text;
begin
  if not is_member() then raise exception 'Not signed in'; end if;
  if p_reset then delete from feeds where person_id = pid; end if;
  insert into feeds (person_id) values (pid) on conflict (person_id) do nothing;
  select token into t from feeds where person_id = pid;
  return t;
end $$;

-- Is the requests window open right now?
create or replace function ballot_open() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select leave_opens_at is not null and now() >= leave_opens_at
     and ballot_closes_at is not null and now() < ballot_closes_at and ballot_resolved_at is null from settings where id = 1), false)
$$;

-- Days over the cap, counting approved, pending and requests-window leave.
create or replace function leave_conflicts(p_start date, p_end date, p_person uuid)
returns table (day date, names text[])
language sql stable security definer set search_path = public as $$
  with days as (select generate_series(p_start, p_end, interval '1 day')::date as day),
  off as (
    select d.day, array_agg(pname(l.person_id) order by l.created_at) as names, count(distinct l.person_id) as n
    from days d
    join leave l on d.day between l.start_date and l.end_date
    join people pp on pp.id = l.person_id and pp.in_roster and pp.status in ('active', 'invited')
    where l.status in ('approved', 'pending', 'ballot') and l.person_id <> p_person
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
  in_window boolean := ballot_open();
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
  if not admin and s.leave_opens_at is not null and now() < s.leave_opens_at then
    raise exception 'Leave requests open on %', to_char(s.leave_opens_at at time zone 'Australia/Brisbane', 'FMDay FMDD Mon YYYY "at" FMHH12:MI am');
  end if;

  perform pg_advisory_xact_lock(4242);

  select count(*) into own_overlap from leave
   where person_id = target.id and status in ('approved', 'pending', 'ballot') and start_date <= p_end and end_date >= p_start;
  if own_overlap > 0 then
    return jsonb_build_object('ok', false, 'error', 'This overlaps leave already booked for ' || person_name(target) || '.');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('date', day, 'names', names)), '[]'::jsonb) into full_days
    from leave_conflicts(p_start, p_end, target.id);
  select coalesce(jsonb_agg(distinct a.date), '[]'::jsonb) into oncall
    from assignments a where a.person_id = target.id and a.date between p_start and p_end and a.date >= today_bne()
     and s.published_version > 0;

  if in_window and not (admin and p_force) then
    -- Requests window: everything entered now is treated as simultaneous; clashes are settled
    -- by the priority list when the window closes.
    st := 'ballot';
  elsif (jsonb_array_length(full_days) > 0 or jsonb_array_length(oncall) > 0) then
    if not p_force then
      return jsonb_build_object('ok', false, 'full', full_days, 'oncall', oncall, 'max', max_off());
    end if;
    st := case when admin then 'approved' else 'pending' end;
  end if;

  insert into leave (person_id, start_date, end_date, kind, note, status, created_by, decided_by)
  values (target.id, p_start, p_end, coalesce(nullif(p_kind, ''), 'Leave'), p_note, st, caller.id, case when st = 'approved' and admin and p_force then caller.id end)
  returning id into new_id;

  perform log_audit('leave.book',
    person_name(target) || ': ' || coalesce(nullif(p_kind, ''), 'Leave') || ' ' || fmt_date(p_start) || case when p_end <> p_start then ' to ' || fmt_date(p_end) else '' end
      || case when st = 'pending' then ' (request, needs admin approval)' when st = 'ballot' then ' (requests window)' when p_force and admin then ' (admin override)' else '' end,
    jsonb_build_object('leave_id', new_id, 'full', full_days, 'oncall', oncall));
  if st = 'pending' then
    perform emit('leave_request', jsonb_build_object('leave_id', new_id));
  end if;
  return jsonb_build_object('ok', true, 'id', new_id, 'status', st, 'full', full_days, 'oncall', oncall);
end $$;

-- Settle the requests window: day by day, where more people asked for a day than the cap
-- allows, the people highest on the priority list keep their whole request; each winner of a
-- clash moves to the bottom of the list, so priority rotates. Requests that lose a clash are
-- declined (the admin can still approve them). All other window requests are approved.
create or replace function resolve_ballot_internal(p_actor uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s settings;
  ord uuid[];
  cap int := max_off();
  d date;
  d0 date;
  d1 date;
  taken int;
  b record;
  keep int;
  winners uuid[];
  winner_names text;
  n_dec int := 0;
  n_app int := 0;
  lid uuid;
begin
  perform pg_advisory_xact_lock(4242);
  select * into s from settings where id = 1;
  -- Priority list: the saved order, then anyone missing from it (by surname).
  ord := (select coalesce(array_agg(x order by i), '{}') from unnest(s.priority_order) with ordinality t(x, i)
          where exists (select 1 from people p where p.id = x and p.in_roster));
  ord := ord || (select coalesce(array_agg(id order by surname, first_name), '{}') from people p
                 where p.in_roster and p.status in ('active', 'invited') and not (p.id = any (ord)));
  select min(start_date), max(end_date) into d0, d1 from leave where status = 'ballot';
  if d0 is not null then
    d := d0;
    while d <= d1 loop
      select count(distinct person_id) into taken from leave where status in ('approved', 'pending') and d between start_date and end_date;
      if taken + (select count(distinct person_id) from leave where status = 'ballot' and d between start_date and end_date) > cap then
        keep := greatest(cap - taken, 0);
        winners := '{}';
        for b in
          select l.id, l.person_id from leave l
          where l.status = 'ballot' and d between l.start_date and l.end_date
          order by coalesce(array_position(ord, l.person_id), 100000), l.created_at
        loop
          if keep > 0 then
            update leave set status = 'approved', decision_note = 'Requests window: kept on priority for ' || fmt_date(d) || '.' where id = b.id;
            winners := winners || b.person_id;
            keep := keep - 1;
            n_app := n_app + 1;
            perform emit('leave_decision', jsonb_build_object('leave_id', b.id));
            ord := array_remove(ord, b.person_id) || b.person_id;  -- rotate
          else
            select string_agg(pname(w), ' and ') into winner_names from unnest(winners) w;
            update leave set status = 'declined',
              decision_note = 'Requests window: ' || fmt_date(d) || ' was over the limit of ' || cap || ' off'
                || coalesce('; priority went to ' || winner_names, '') || '. Ask the admin if this leave is essential.'
             where id = b.id;
            n_dec := n_dec + 1;
            perform emit('leave_decision', jsonb_build_object('leave_id', b.id));
          end if;
        end loop;
      end if;
      d := d + 1;
    end loop;
  end if;
  for lid in select id from leave where status = 'ballot' loop
    update leave set status = 'approved', decision_note = 'Requests window: no clash.' where id = lid;
    n_app := n_app + 1;
    perform emit('leave_decision', jsonb_build_object('leave_id', lid));
  end loop;
  update settings set ballot_resolved_at = now(), priority_order = ord where id = 1;
  insert into audit (actor, action, summary, detail) values (p_actor, 'leave.ballot',
    'Requests window settled: ' || n_app || ' approved, ' || n_dec || ' declined on priority',
    jsonb_build_object('approved', n_app, 'declined', n_dec, 'priority_after', ord));
  return jsonb_build_object('approved', n_app, 'declined', n_dec);
end $$;
revoke execute on function resolve_ballot_internal(uuid) from public, anon, authenticated;

create or replace function resolve_ballot() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Admin only'; end if;
  return resolve_ballot_internal((me()).id);
end $$;

create or replace function auto_resolve_ballot() returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from settings where id = 1 and ballot_closes_at is not null and ballot_closes_at <= now() and ballot_resolved_at is null) then
    perform resolve_ballot_internal(null);
  end if;
end $$;
revoke execute on function auto_resolve_ballot() from public, anon, authenticated;

select cron.unschedule(jobname) from cron.job where jobname = 'roster-ballot';
select cron.schedule('roster-ballot', '*/10 * * * *', $$ select public.auto_resolve_ballot() $$);

grant execute on function my_feed_token(boolean), ballot_open(), resolve_ballot(), book_leave(date, date, text, text, uuid, boolean),
  leave_conflicts(date, date, uuid) to authenticated;
revoke execute on function ballot_open(), my_feed_token(boolean), resolve_ballot() from anon, public;
grant execute on all functions in schema public to service_role;
