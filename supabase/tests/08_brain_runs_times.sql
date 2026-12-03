-- AC29 — a run's times are in order (Q8).
--
-- Found on mtb on 3 Dec: the first gather row finished 0.2s before it started,
-- because brain-ingest stamped started_at from the function's clock and
-- finished_at from the database's now(), the time its transaction began. Run
-- rows are the only evidence a batch ran (D8), so one that cannot have happened
-- is refused, whoever writes it.

begin;
select plan(3);

select throws_ok(
  $$insert into brain.runs (kind, status, started_at, finished_at)
    values ('gather', 'ok', now(), now() - interval '1 second')$$,
  '23514', null, 'a run that finishes before it starts is refused');

-- How brain-ingest stamps a gather row: both times from the database clock.
set local role brain_intake;
select lives_ok(
  $$insert into brain.runs (kind, status, items_taken, items_done, started_at, finished_at)
    values ('gather', 'ok', 6, 6, now(), clock_timestamp())$$,
  'a gather row stamped from the database clock is accepted');
reset role;

select lives_ok(
  $$insert into brain.runs (kind, status) values ('curate', 'running')$$,
  'a run still in progress has no finish time, and is accepted');

select * from finish();
rollback;
