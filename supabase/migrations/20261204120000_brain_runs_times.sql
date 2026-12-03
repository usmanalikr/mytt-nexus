-- MyTT Brain — a run cannot finish before it starts (Q8, AC29).
--
-- Usman applies this (D3), after 20261204110000_brain_gather_runs.sql; on mtb,
-- in the SQL editor. Its down migration is
-- supabase/down/20261204120000_brain_runs_times_down.sql.
--
-- On 3 Dec the first gather row on mtb finished 0.2s before it started:
-- brain-ingest took its start from the function's clock and its finish from the
-- database's. brain-ingest now takes both from the database. This constraint
-- makes the rule hold for every writer, so a clock mismatch is refused rather
-- than recorded as a run that cannot have happened.

-- Rows already written that way: the finish is the later, truer time.
update brain.runs set started_at = finished_at
where finished_at is not null and finished_at < started_at;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'brain_runs_finish_after_start') then
    alter table brain.runs add constraint brain_runs_finish_after_start
      check (finished_at is null or finished_at >= started_at);
  end if;
end
$$;
