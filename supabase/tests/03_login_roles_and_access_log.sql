-- The service roles can log in once Usman sets their passwords, and the access
-- log takes rows only from members.
--
-- The Edge Functions connect with BRAIN_INTAKE_DB_URL and BRAIN_CURATOR_DB_URL
-- as these roles, so a NOLOGIN role meant functions that could never connect.
-- The migration makes them LOGIN with no password: nobody can sign in as them
-- until a password is set in the SQL editor, and none is ever in this repo.
--
-- The access log is the audit trail. With sign-up on, a stranger with no
-- membership row could otherwise add forged rows to it.

begin;
select plan(7);

select ok((select rolcanlogin from pg_roles where rolname = 'brain_intake'),
  'brain_intake can log in');
select ok((select rolcanlogin from pg_roles where rolname = 'brain_curator'),
  'brain_curator can log in');
select is((select count(*) from pg_authid
           where rolname in ('brain_intake', 'brain_curator') and rolpassword is not null)::int,
  0, 'the migration sets no password: Usman does, outside the repo');
select ok((select rolconnlimit between 1 and 10 from pg_roles where rolname = 'brain_intake'),
  'brain_intake has a small connection limit');

insert into brain.members (user_id, tier, is_owner, note) values
  ('00000000-0000-0000-0000-000000000003'::uuid, 3, false, 'developer');

set local role authenticated;

set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000003';
select lives_ok(
  $$insert into brain.access_log (user_id, tool, row_count)
    values ('00000000-0000-0000-0000-000000000003', 'search', 2)$$,
  'a member may log their own call');

set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000004';
select throws_ok(
  $$insert into brain.access_log (user_id, tool, row_count)
    values ('00000000-0000-0000-0000-000000000004', 'search', 999999)$$,
  '42501', null,
  'a signed-in stranger with no membership row cannot write the access log');

set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000003';
select throws_ok(
  $$insert into brain.access_log (user_id, tool, row_count)
    values ('00000000-0000-0000-0000-00000000000f', 'search', 1)$$,
  '42501', null,
  'a member cannot log a call as someone else');

select * from finish();
rollback;
