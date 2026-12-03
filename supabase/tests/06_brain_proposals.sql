-- AC27 — brain_proposals (Q7)
--
-- A proposal is a suggested change to ClickUp or the sheet. In Phase 0 it is
-- only ever stored: nothing applies it. Its author and the owner may read it;
-- no other member may, because a proposal can quote what its author could see.
-- Citing an item the author cannot read is refused exactly like citing one
-- that does not exist.

begin;
select plan(13);

insert into brain.members (user_id, tier, is_owner, note) values
  ('00000000-0000-0000-0000-00000000000f'::uuid, 1, true,  'owner'),
  ('00000000-0000-0000-0000-000000000003'::uuid, 3, false, 'developer'),
  ('00000000-0000-0000-0000-000000000004'::uuid, 3, false, 'another developer');

insert into brain.items (id, tier, kind, title, body) values
  ('b0000000-0000-0000-0000-000000000003', 3, 'status', 'Delivery item', 'x'),
  ('b0000000-0000-0000-0000-000000000001', 1, 'decision', 'Governance item', 'y');

select has_table('brain', 'proposals', 'brain.proposals exists');

set local role authenticated;

-- --- a member proposes -------------------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000003';

select is(
  (brain.propose_change('clickup_task', 'DEV-39913', 'Move to Sprint 9', 'Blocked on H1',
     array['b0000000-0000-0000-0000-000000000003']::uuid[]) ->> 'status'),
  'pending', 'a member''s proposal is stored as pending');
select is((select count(*) from brain.proposals)::int, 1, 'the author reads their own proposal');
select is((select proposed_by from brain.proposals),
  '00000000-0000-0000-0000-000000000003'::uuid, 'the author is the caller');

select throws_ok(
  $$select brain.propose_change('clickup_task', 'DEV-1', 'x', 'y',
      array['b0000000-0000-0000-0000-000000000001']::uuid[])$$,
  '22023', null, 'citing an item above your tier is refused');
select throws_ok(
  $$select brain.propose_change('clickup_task', 'DEV-1', 'x', 'y',
      array['b0000000-0000-0000-0000-0000000000ff']::uuid[])$$,
  '22023', null, 'citing an item that does not exist is refused the same way');
select throws_ok(
  $$insert into brain.proposals (proposed_by, target_kind, target_ref, change, reason)
    values ('00000000-0000-0000-0000-000000000004', 'clickup_task', 'DEV-1', 'x', 'y')$$,
  '42501', null, 'a member cannot propose in someone else''s name');
-- RLS hides the row from an UPDATE rather than refusing it, so the test is
-- that nothing changed, not that an error was raised.
update brain.proposals set status = 'approved';
select is((select status from brain.proposals), 'pending', 'a member cannot decide a proposal');

-- --- another member ----------------------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000004';
select is((select count(*) from brain.proposals)::int, 0, 'another member reads none of it');

-- --- the owner ---------------------------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-00000000000f';
select is((select count(*) from brain.proposals)::int, 1, 'the owner reads every proposal');
select lives_ok($$update brain.proposals set status = 'approved', decided_at = now(),
                  decided_by = auth.uid()$$, 'the owner can decide a proposal');

-- --- a signed-in stranger, and anon ------------------------------------------
set local request.jwt.claim.sub = '00000000-0000-0000-0000-000000000009';
select throws_ok(
  $$select brain.propose_change('clickup_task', 'DEV-1', 'x', 'y', '{}'::uuid[])$$,
  '42501', null, 'a non-member cannot propose');

reset role;
set local role anon;
select throws_ok(
  $$select brain.propose_change('clickup_task', 'DEV-1', 'x', 'y', '{}'::uuid[])$$,
  '42501', null, 'anon cannot propose');

select * from finish();
rollback;
