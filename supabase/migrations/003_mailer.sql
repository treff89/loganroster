-- Event claiming for the mailer, e-mail reply decisions, scheduled jobs.

alter table events add column if not exists claimed_at timestamptz;

create or replace function claim_events(p_limit int default 10) returns setof events
language plpgsql security definer set search_path = public as $$
begin
  -- events stuck in processing (function crashed) go back to the queue
  update events set status = 'queued' where status = 'processing' and claimed_at < now() - interval '10 minutes';
  return query
  update events e set status = 'processing', tries = e.tries + 1, claimed_at = now()
  where e.id in (
    select id from events
    where status = 'queued' or (status = 'error' and tries < 5 and claimed_at < now() - (interval '2 minutes' * tries))
    order by id limit p_limit for update skip locked)
  returning e.*;
end $$;
revoke execute on function claim_events(int) from public, anon, authenticated;

create or replace function respond_swap_email(p_token text, p_approve boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare sw swaps;
begin
  select * into sw from swaps where token = p_token;
  if sw.id is null then return jsonb_build_object('ok', false, 'message', 'Unknown swap'); end if;
  return apply_swap_decision(sw.id, p_approve, 'e-mail reply', sw.counterpart);
end $$;
revoke execute on function respond_swap_email(text, boolean) from public, anon, authenticated;

create extension if not exists pg_cron;

select cron.unschedule(jobname) from cron.job where jobname in ('roster-mailer', 'roster-housekeeping');
select cron.schedule('roster-mailer', '* * * * *', $$
  select net.http_post(
    url := (select value from private.config where key = 'mailer_url'),
    body := '{"reason":"cron"}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select value from private.config where key = 'cron_secret')),
    timeout_milliseconds := 60000)
  where exists (select 1 from private.config where key = 'mailer_url')
$$);
select cron.schedule('roster-housekeeping', '0 17 * * *', $$ select public.housekeeping() $$);

-- The edge functions use the service role.
grant execute on all functions in schema public to service_role;
