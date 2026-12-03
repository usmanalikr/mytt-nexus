-- AC30 — brain_intake_gather_runs (Q8)
--
-- brain-ingest records one brain.runs row of kind 'gather' per batch. Its role,
-- brain_intake, is the one a leaked ingest token reaches, so it gets exactly
-- that and no more: it may add gather rows, and may not read brain.runs, add a
-- curate row, or change any row (AC21).

begin;
select plan(5);

set local role brain_intake;

select lives_ok(
  $$insert into brain.runs (kind, status, items_taken, items_done, finished_at)
    values ('gather', 'ok', 3, 2, now())$$,
  'brain_intake can record a gather run');
select throws_ok(
  $$insert into brain.runs (kind, status) values ('curate', 'ok')$$,
  '42501', null, 'brain_intake cannot record a curate run');
select throws_ok(
  $$select count(*) from brain.runs$$,
  '42501', null, 'brain_intake cannot read brain.runs');
select throws_ok(
  $$update brain.runs set status = 'failed'$$,
  '42501', null, 'brain_intake cannot change a run');

reset role;
select is((select count(*) from brain.runs where kind = 'gather')::int, 1,
  'exactly the one gather row was written');

select * from finish();
rollback;
