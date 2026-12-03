-- AC24 — brain_status_visibility (Q6)
--
-- brain.status() is what the MCP `status` tool returns. It is SECURITY
-- DEFINER, because members cannot read brain.runs, brain_private.sources or the
-- queue, so the function itself is the only thing standing between a member
-- and the owner-only detail. A member sees health: is it running, how fresh
-- is it. Run errors, flag counts, source names and the database size are the
-- owner's alone — a source name can say which private chat is gathered, and an
-- error can quote what failed.

begin;
select plan(17);

insert into brain.members (user_id, tier, is_owner, note) values
  ('00000000-0000-0000-0000-00000000000f'::uuid, 1, true,  'owner'),
  ('00000000-0000-0000-0000-000000000003'::uuid, 3, false, 'developer');

insert into brain_private.items (id, source, source_id, kind, body, body_sha256) values
  ('bbbbbbbb-0000-0000-0000-000000000004'::uuid, 'clickup.chat:leadership-room', 'c-1', 'chat',
   'Screened chat text.', repeat('b', 64));

insert into brain_private.sources (source, watermark, last_run_at) values
  ('clickup.chat:leadership-room', now() - interval '1 hour', now() - interval '1 hour'),
  ('em_tracker.meetings',          now() - interval '3 days', now() - interval '3 days');

insert into brain.flags (private_item_id, flag_reason) values
  ('bbbbbbbb-0000-0000-0000-000000000004'::uuid, 'unsure of tier');

-- An older run that failed with a telling error, then a curate batch that has
-- been "running" for two hours: the batch died, and nothing reported it (D8).
insert into brain.runs (kind, started_at, finished_at, status, error) values
  ('curate', now() - interval '3 hours', now() - interval '3 hours', 'failed',
   'SECRET-ERROR-TEXT about item bbbbbbbb'),
  ('curate', now() - interval '2 hours', null, 'running', null),
  ('gather', now() - interval '1 hour', now() - interval '1 hour', 'ok', null);

select has_function('brain', 'status', array[]::text[], 'brain.status() exists');

set local role authenticated;

-- --- a tier-3 member ---------------------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000003';

select ok(brain.status() is not null, 'a member gets an answer');
select ok(brain.status() ?& array['curator', 'gather', 'queue', 'freshness'],
  'a member sees the curator, the gather, the queue and freshness');
select ok(not (brain.status() ?| array['runs', 'open_flags', 'sources', 'database_mb']),
  'a member does not see runs, flags, sources or the database size');
select is(brain.status() #>> '{curator,status}', 'running',
  'a member sees the latest curate run''s status');
select is(brain.status() #>> '{curator,stalled}', 'true',
  'a run open for hours is reported as stalled');
select ok(not (brain.status() -> 'curator' ? 'error'),
  'a member does not see the run''s error field');
select is((brain.status() #>> '{freshness,sources}')::int, 2,
  'a member sees how many sources there are');
select is((brain.status() #>> '{freshness,stale_over_24h}')::int, 1,
  'a member sees how many are stale');
select ok(position('leadership-room' in brain.status()::text) = 0,
  'no source name reaches a member');
select ok(position('SECRET-ERROR-TEXT' in brain.status()::text) = 0,
  'no run error reaches a member');

-- --- the owner ---------------------------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000f';

select ok(brain.status() ?& array['curator', 'queue', 'freshness', 'runs', 'open_flags', 'sources', 'database_mb'],
  'the owner sees health and the detail');
select is((brain.status() ->> 'open_flags')::int, 1, 'the owner sees the open flag count');
select is(jsonb_array_length(brain.status() -> 'sources'), 2, 'the owner sees every source');
select ok(position('SECRET-ERROR-TEXT' in brain.status()::text) > 0, 'the owner sees run errors');

-- --- a signed-in stranger, and anon ------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000009';
select is(brain.status(), null, 'a caller with no membership row gets NULL');

reset role;
set local role anon;
select throws_ok('select brain.status()', '42501', null, 'anon cannot call brain.status()');

select * from finish();
rollback;
