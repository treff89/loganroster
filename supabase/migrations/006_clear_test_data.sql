-- One-off: remove the synthetic test department (brisbaneserver+lrt-*@gmail.com) and everything
-- built with it, so the admin can start for real. Real people, their leave, rules, holidays,
-- settings and the distribution list are kept.
create or replace function test_people_count() returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from people where email ilike 'brisbaneserver+lrt-%@gmail.com'
$$;

create or replace function clear_test_data() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller people := me();
  ids uuid[];
  uids uuid[];
  n int;
begin
  if not is_admin() then raise exception 'Admin only'; end if;
  select array_agg(id), array_agg(user_id) filter (where user_id is not null), count(*)
    into ids, uids, n from people where email ilike 'brisbaneserver+lrt-%@gmail.com';
  if coalesce(n, 0) = 0 then return jsonb_build_object('ok', true, 'removed', 0); end if;

  -- The roster, its versions and the activity were all made with the test people.
  delete from swaps where true;
  delete from assignments where true;
  delete from draft where true;
  delete from publications where true;
  delete from leave where person_id = any(ids);
  delete from feeds where person_id = any(ids);
  delete from distribution where email ilike 'brisbaneserver+lrt-%@gmail.com';
  delete from email_codes where user_id = any(coalesce(uids, '{}'));
  delete from verified_sessions where user_id = any(coalesce(uids, '{}'));
  delete from people where id = any(ids);
  delete from auth.users where id = any(coalesce(uids, '{}'));
  delete from events where true;
  delete from outbox where true;
  update settings set published_version = 0, published_at = null, draft_updated_at = null, draft_report = null,
    draft_base_version = null, ballot_resolved_at = null,
    priority_order = coalesce((select array_agg(x) from unnest(priority_order) x where x <> all(ids)), '{}')
  where id = 1;
  delete from audit where true;
  insert into audit (actor, action, summary)
    values (case when caller.id = any(ids) then null else caller.id end, 'admin.clear_test_data',
            format('Test data removed (%s test people, with the trial roster, swaps and activity log)', n));
  return jsonb_build_object('ok', true, 'removed', n, 'self', caller.id = any(ids));
end $$;

revoke execute on function clear_test_data(), test_people_count() from public, anon;
grant execute on function clear_test_data(), test_people_count() to authenticated, service_role;
