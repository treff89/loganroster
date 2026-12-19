-- Table privileges (this project does not grant them by default). Row level security decides
-- which rows each signed-in person can see or change; anon gets nothing.
grant usage on schema public to authenticated, service_role, anon;
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
revoke all on all tables in schema public from anon;

-- Secrets stay server-side.
revoke all on email_codes, verified_sessions, feeds from authenticated;
revoke select on swaps from authenticated;
grant select (id, ref, proposer, counterpart, give, take, message, status, created_at, responded_at, responded_via,
  decided_by, applied_version, fail_reason) on swaps to authenticated;
grant select on verified_sessions to supabase_auth_admin;
