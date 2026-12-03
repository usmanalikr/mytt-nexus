-- AC26 — brain_sprint_and_backlog_row (Q7)
--
-- brain.sprint() and brain.backlog_row() read brain_private to find which
-- published items belong to a sprint or a backlog row, because a published
-- item reaches its source only through private_item_id. That makes them
-- SECURITY DEFINER, so they are themselves the access rule: they may follow
-- the link, but what they return is published items the caller's tier allows,
-- and never a word of private text.

begin;
select plan(18);

insert into brain.members (user_id, tier, is_owner, note) values
  ('00000000-0000-0000-0000-00000000000f'::uuid, 1, true,  'owner'),
  ('00000000-0000-0000-0000-000000000003'::uuid, 3, false, 'developer');

-- Private sources: two Sprint 8 tasks, a Sprint 80 task that must not match
-- "Sprint 8", a sprint list, a backlog row naming DEV-100, and a task DEV-100.
insert into brain_private.items (id, source, source_id, kind, title, body, body_sha256, occurred_at) values
  ('a0000000-0000-0000-0000-000000000001', 'clickup.tasks', 't1', 'task', 'DEV-1 Alerts',
   'Status: review. List: Sprint 8 (11/24 - 12/7). PRIVATE-TEXT-ONE', repeat('a', 64), now() - interval '2 days'),
  ('a0000000-0000-0000-0000-000000000002', 'clickup.tasks', 't2', 'task', 'DEV-2 Reminders',
   'Status: on uat. List: Sprint 8 (11/24 - 12/7).', repeat('b', 64), now() - interval '1 day'),
  ('a0000000-0000-0000-0000-000000000003', 'clickup.tasks', 't3', 'task', 'DEV-3 Old',
   'List: Sprint 80 (old).', repeat('c', 64), now() - interval '300 days'),
  ('a0000000-0000-0000-0000-000000000004', 'clickup.sprints', 's8', 'sprint', 'Sprint 8 (11/24 - 12/7)',
   'Sprint list.', repeat('d', 64), now() - interval '3 days'),
  ('a0000000-0000-0000-0000-000000000005', 'sheet.backlog', 'Backlog!row3', 'backlog_row', 'Forms need sign-in',
   'Click task: https://app.clickup.com/t/3316051/DEV-100. PRIVATE-ROW-TEXT', repeat('e', 64), null),
  ('a0000000-0000-0000-0000-000000000006', 'clickup.tasks', 't100', 'task', 'DEV-100 Guard the form route',
   'List: Sprint 7.', repeat('f', 64), now() - interval '20 days'),
  ('a0000000-0000-0000-0000-000000000007', 'clickup.tasks', 't1000', 'task', 'DEV-1000 Unrelated',
   'List: Sprint 7.', repeat('9', 64), now() - interval '20 days');

-- Published items: one per tier for the first Sprint 8 task, and items from
-- the row, the linked task, Sprint 80 and the unrelated DEV-1000.
insert into brain.items (tier, kind, title, body, private_item_id) values
  (1, 'blocker', 'Governance-only blocker', 'b1', 'a0000000-0000-0000-0000-000000000001'),
  (3, 'status',  'Alerts in review',        'b2', 'a0000000-0000-0000-0000-000000000001'),
  (3, 'status',  'Reminders on UAT',        'b3', 'a0000000-0000-0000-0000-000000000002'),
  (3, 'status',  'Old sprint item',         'b4', 'a0000000-0000-0000-0000-000000000003'),
  (3, 'scope',   'Forms need sign-in',      'b5', 'a0000000-0000-0000-0000-000000000005'),
  (2, 'scope',   'Leads-only row note',     'b6', 'a0000000-0000-0000-0000-000000000005'),
  (3, 'technical', 'Form route guarded',    'b7', 'a0000000-0000-0000-0000-000000000006'),
  (3, 'technical', 'Unrelated work',        'b8', 'a0000000-0000-0000-0000-000000000007');

select has_function('brain', 'sprint', array['text'], 'brain.sprint(text) exists');
select has_function('brain', 'backlog_row', array['text'], 'brain.backlog_row(text) exists');

set local role authenticated;

-- --- a tier-3 member ---------------------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000003';

select is(brain.sprint('Sprint 8') ->> 'sprint', 'Sprint 8', 'the sprint asked for is named');
select is(
  (select array_agg(t order by t) from jsonb_path_query(brain.sprint('Sprint 8'), '$.by_kind.*[*].title') t),
  array['"Alerts in review"', '"Reminders on UAT"']::jsonb[],
  'a member gets the tier-3 items of Sprint 8, and not Sprint 80''s');
select ok(position('Governance-only' in brain.sprint('Sprint 8')::text) = 0,
  'a tier-1 item never reaches a member');
select ok(position('PRIVATE-TEXT' in brain.sprint('Sprint 8')::text) = 0,
  'no private text reaches a member');
select is(brain.sprint(null) ->> 'sprint', 'Sprint 8 (11/24 - 12/7)',
  'with no name, the latest sprint is chosen');
select is(jsonb_array_length(jsonb_path_query_array(brain.sprint('Sprint 99'), '$.by_kind.*[*]')), 0,
  'a sprint with nothing readable is empty');

select is(
  (select array_agg(t order by t) from jsonb_path_query(brain.backlog_row('Backlog!row3'), '$.row[*].title') t),
  array['"Forms need sign-in"']::jsonb[],
  'a member gets the row''s tier-3 item only');
select is(
  (select array_agg(t order by t) from jsonb_path_query(brain.backlog_row('Backlog!row3'), '$.linked[*].title') t),
  array['"Form route guarded"']::jsonb[],
  'the item sharing DEV-100 is linked, and DEV-1000 is not');
select ok(position('PRIVATE-ROW-TEXT' in brain.backlog_row('Backlog!row3')::text) = 0,
  'no private row text reaches a member');
select ok(position('Leads-only' in brain.backlog_row('Backlog!row3')::text) = 0,
  'a tier-2 item never reaches a tier-3 member');
select is(brain.backlog_row('Backlog!row999') -> 'row', '[]'::jsonb,
  'an unknown row looks like an empty one');

-- --- the owner ---------------------------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000f';
select ok(position('Governance-only' in brain.sprint('Sprint 8')::text) > 0,
  'the owner sees the tier-1 item too');
select ok(position('Leads-only' in brain.backlog_row('Backlog!row3')::text) > 0,
  'the owner sees the tier-2 row item');

-- --- a signed-in stranger, and anon ------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000009';
select is(brain.sprint('Sprint 8'), null, 'a non-member gets NULL from sprint');
select is(brain.backlog_row('Backlog!row3'), null, 'a non-member gets NULL from backlog_row');

reset role;
set local role anon;
select throws_ok('select brain.sprint(''Sprint 8'')', '42501', null, 'anon cannot call brain.sprint()');

select * from finish();
rollback;
