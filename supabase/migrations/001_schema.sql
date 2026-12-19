-- Logan Hospital Orthopaedics on-call roster: schema, security and server-side logic.
-- Idempotent where practical; applied with tools/sql.sh.

create extension if not exists pgcrypto;
create extension if not exists citext;

-- ------------------------------------------------------------------ tables

create table if not exists settings (
  id int primary key default 1 check (id = 1),
  dept_name text not null default 'Logan Hospital Orthopaedics',
  period_start date not null default '2027-02-01',
  period_end date not null default '2027-08-08',
  weekend_days int[] not null default '{5,6,0}',
  priority_base numeric not null default 4,
  swap_needs_admin boolean not null default false,
  include_mobile_pdf boolean not null default true,
  site_url text not null default 'https://treff89.github.io/loganroster/',
  published_version int not null default 0,
  published_at timestamptz,
  draft_updated_at timestamptz,
  draft_note text,
  draft_report jsonb,
  draft_base_version int,
  updated_at timestamptz not null default now()
);
insert into settings (id) values (1) on conflict do nothing;

create table if not exists people (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete set null,
  first_name text not null,
  surname text not null,
  email citext not null unique,
  mobile text,
  role text not null default 'registrar' check (role in ('registrar', 'pho')),
  fte numeric not null default 1 check (fte > 0 and fte <= 1),
  start_date date,
  end_date date,
  in_roster boolean not null default true,
  is_admin boolean not null default false,
  status text not null default 'invited' check (status in ('invited', 'pending', 'active', 'inactive')),
  credit jsonb not null default '{}'::jsonb,
  invited_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists rules (
  id uuid primary key default gen_random_uuid(),
  position int not null,
  type text not null,
  enabled boolean not null default true,
  params jsonb not null default '{}'::jsonb,
  note text,
  updated_at timestamptz not null default now()
);

create table if not exists holidays (
  date date primary key,
  name text not null
);

create table if not exists leave (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references people(id) on delete cascade,
  start_date date not null,
  end_date date not null,
  kind text not null default 'Leave',
  note text,
  status text not null default 'approved' check (status in ('approved', 'pending', 'declined')),
  created_at timestamptz not null default now(),
  created_by uuid references people(id) on delete set null,
  decided_by uuid references people(id) on delete set null,
  check (end_date >= start_date)
);
create index if not exists leave_dates on leave (start_date, end_date);

-- Published roster (what everyone sees) and the admin's working copy.
create table if not exists assignments (
  date date not null,
  slot int not null default 0,
  person_id uuid references people(id) on delete set null,
  source text not null default 'auto',
  primary key (date, slot)
);
create table if not exists draft (
  date date not null,
  slot int not null default 0,
  person_id uuid references people(id) on delete set null,
  pinned boolean not null default false,
  primary key (date, slot)
);

create table if not exists publications (
  version int primary key,
  published_at timestamptz not null default now(),
  published_by uuid references people(id) on delete set null,
  kind text not null,
  summary text,
  changes jsonb not null default '[]'::jsonb
);

create table if not exists swaps (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique default upper(substr(encode(gen_random_bytes(4), 'hex'), 1, 6)),
  proposer uuid not null references people(id) on delete cascade,
  counterpart uuid not null references people(id) on delete cascade,
  give date[] not null default '{}',
  take date[] not null default '{}',
  message text,
  status text not null default 'pending'
    check (status in ('pending', 'awaiting_admin', 'approved', 'declined', 'cancelled', 'expired', 'failed')),
  token text not null default encode(gen_random_bytes(18), 'hex'),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  responded_via text,
  decided_by uuid references people(id) on delete set null,
  applied_version int,
  fail_reason text
);

create table if not exists audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor uuid references people(id) on delete set null,
  action text not null,
  summary text not null,
  detail jsonb
);

create table if not exists outbox (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  kind text not null,
  to_email text not null,
  subject text not null,
  body text not null,
  attach_pdf boolean not null default false,
  reply_to text,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'error')),
  tries int not null default 0,
  error text,
  sent_at timestamptz
);

create table if not exists distribution (
  id uuid primary key default gen_random_uuid(),
  email citext not null unique,
  label text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Second factor: e-mailed codes and the sessions that passed them.
create table if not exists email_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  session_id uuid not null,
  code_hash text not null,
  attempts int not null default 0,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create table if not exists verified_sessions (
  session_id uuid primary key,
  user_id uuid not null,
  expires_at timestamptz not null
);

-- ------------------------------------------------------------------ helpers

create or replace function me() returns people
language sql stable security definer set search_path = public as $$
  select * from people where user_id = auth.uid() limit 1
$$;

create or replace function mfa_ok() returns boolean
language sql stable as $$
  select coalesce((auth.jwt() ->> 'mfa_email')::boolean, false)
$$;

create or replace function is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select mfa_ok() and exists (select 1 from people where user_id = auth.uid() and status = 'active')
$$;

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select mfa_ok() and exists (select 1 from people where user_id = auth.uid() and status = 'active' and is_admin)
$$;

create or replace function person_name(p people) returns text
language sql immutable as $$ select p.first_name || ' ' || p.surname $$;

create or replace function pname(pid uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select first_name || ' ' || surname from people where id = pid), 'Unfilled')
$$;

create or replace function today_bne() returns date
language sql stable as $$ select (now() at time zone 'Australia/Brisbane')::date $$;

create or replace function fmt_date(d date) returns text
language sql immutable as $$ select trim(to_char(d, 'Dy')) || ' ' || extract(day from d)::int || ' ' || trim(to_char(d, 'Mon YYYY')) $$;

create or replace function log_audit(p_action text, p_summary text, p_detail jsonb default null) returns void
language sql security definer set search_path = public as $$
  insert into audit (actor, action, summary, detail) values ((select id from people where user_id = auth.uid()), p_action, p_summary, p_detail)
$$;

-- ------------------------------------------------------------------ auth hook (second factor claim)

create or replace function custom_access_token_hook(event jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  claims jsonb := event -> 'claims';
  sid uuid;
  ok boolean := false;
begin
  begin
    sid := (claims ->> 'session_id')::uuid;
  exception when others then sid := null;
  end;
  -- Sessions that began from an e-mailed link (invite, sign-up confirmation, password reset)
  -- already prove control of the mailbox, which is the second factor.
  if exists (select 1 from jsonb_array_elements(coalesce(claims -> 'amr', '[]'::jsonb)) a
             where a ->> 'method' in ('otp', 'invite', 'recovery', 'email/signup', 'magiclink', 'email_change')) then
    ok := true;
  elsif sid is not null then
    select exists (select 1 from verified_sessions v where v.session_id = sid and v.expires_at > now()) into ok;
  end if;
  claims := jsonb_set(claims, '{mfa_email}', to_jsonb(ok));
  return jsonb_set(event, '{claims}', claims);
end $$;

grant usage on schema public to supabase_auth_admin;
grant execute on function custom_access_token_hook(jsonb) to supabase_auth_admin;
revoke execute on function custom_access_token_hook(jsonb) from authenticated, anon, public;
grant select on verified_sessions to supabase_auth_admin;

-- Link new auth users to a pre-created person (by e-mail) or create a pending person.
create or replace function on_auth_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  pid uuid;
begin
  select id into pid from people where email = new.email::citext;
  if pid is not null then
    update people set user_id = new.id,
      first_name = coalesce(nullif(meta ->> 'first_name', ''), first_name),
      surname = coalesce(nullif(meta ->> 'surname', ''), surname),
      mobile = coalesce(nullif(meta ->> 'mobile', ''), mobile)
    where id = pid;
  else
    insert into people (user_id, first_name, surname, email, mobile, role, status)
    values (new.id, coalesce(nullif(meta ->> 'first_name', ''), split_part(new.email, '@', 1)),
            coalesce(meta ->> 'surname', ''), new.email, meta ->> 'mobile',
            case when meta ->> 'role' = 'pho' then 'pho' else 'registrar' end, 'pending');
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function on_auth_user();

-- Called after the person has confirmed their e-mail and set a password.
create or replace function complete_profile(p_first text, p_surname text, p_mobile text) returns people
language plpgsql security definer set search_path = public as $$
declare
  p people;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if coalesce(trim(p_first), '') = '' or coalesce(trim(p_surname), '') = '' or coalesce(trim(p_mobile), '') = '' then
    raise exception 'First name, surname and mobile are required';
  end if;
  update people set first_name = trim(p_first), surname = trim(p_surname), mobile = trim(p_mobile),
    status = case when status = 'invited' then 'active' else status end
  where user_id = auth.uid() returning * into p;
  if p.id is null then raise exception 'No roster account for this login'; end if;
  insert into audit (actor, action, summary) values (p.id, 'profile', person_name(p) || ' updated their details.');
  return p;
end $$;

-- ------------------------------------------------------------------ row level security

alter table settings enable row level security;
alter table people enable row level security;
alter table rules enable row level security;
alter table holidays enable row level security;
alter table leave enable row level security;
alter table assignments enable row level security;
alter table draft enable row level security;
alter table publications enable row level security;
alter table swaps enable row level security;
alter table audit enable row level security;
alter table outbox enable row level security;
alter table distribution enable row level security;
alter table email_codes enable row level security;
alter table verified_sessions enable row level security;

do $$
declare t text;
begin
  foreach t in array array['settings','people','rules','holidays','leave','assignments','publications','swaps','audit'] loop
    execute format('drop policy if exists member_read on %I', t);
    execute format('create policy member_read on %I for select using (is_member())', t);
  end loop;
  foreach t in array array['settings','people','rules','holidays','leave','assignments','draft','publications','swaps','audit','outbox','distribution'] loop
    execute format('drop policy if exists admin_all on %I', t);
    execute format('create policy admin_all on %I for all using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

-- Everyone signed in can read their own person row (needed before approval / second factor).
drop policy if exists own_read on people;
create policy own_read on people for select using (user_id = auth.uid());

-- Swap tokens are secret: members see swaps but not tokens (column privilege below).
revoke select on swaps from authenticated, anon;
grant select (id, ref, proposer, counterpart, give, take, message, status, created_at, responded_at, responded_via,
  decided_by, applied_version, fail_reason) on swaps to authenticated;
grant insert, update, delete on swaps to authenticated;

revoke all on email_codes, verified_sessions from authenticated, anon;
revoke all on outbox, distribution, draft from anon;

-- ------------------------------------------------------------------ audit triggers for admin edits

create or replace function audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  actor uuid := (select id from people where user_id = auth.uid());
  summary text;
  rec jsonb := to_jsonb(coalesce(new, old));
begin
  if auth.uid() is null then return coalesce(new, old); end if; -- server-side changes log themselves
  summary := case tg_table_name
    when 'people' then initcap(lower(tg_op)) || ' person ' || coalesce(rec ->> 'first_name', '') || ' ' || coalesce(rec ->> 'surname', '')
    when 'rules' then initcap(lower(tg_op)) || ' rule ' || coalesce(rec ->> 'type', '')
    when 'holidays' then initcap(lower(tg_op)) || ' public holiday ' || coalesce(rec ->> 'date', '') || ' ' || coalesce(rec ->> 'name', '')
    when 'distribution' then initcap(lower(tg_op)) || ' distribution address ' || coalesce(rec ->> 'email', '')
    when 'settings' then 'Update settings'
    else initcap(lower(tg_op)) || ' ' || tg_table_name end;
  insert into audit (actor, action, summary, detail)
  values (actor, lower(tg_table_name) || '.' || lower(tg_op), summary,
          jsonb_build_object('old', case when tg_op <> 'INSERT' then to_jsonb(old) end, 'new', case when tg_op <> 'DELETE' then to_jsonb(new) end));
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['people','rules','holidays','distribution','settings'] loop
    execute format('drop trigger if exists audit_%s on %I', t, t);
    execute format('create trigger audit_%s after insert or update or delete on %I for each row execute function audit_row()', t, t);
  end loop;
end $$;
