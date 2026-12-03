-- MyTT Brain — let brain-ingest record its gather runs (Q8).
--
-- Usman applies this (D3), after 20261204100000_brain_q7_tools.sql; on mtb, in
-- the SQL editor. Its down migration is
-- supabase/down/20261204110000_brain_gather_runs_down.sql.
--
-- brain-ingest writes one brain.runs row of kind 'gather' per batch, so the
-- status tool's `gather` field says when the brain last gathered. Its role,
-- brain_intake, is what a leaked ingest token reaches, so it gets exactly that
-- and no more: INSERT of gather rows. No SELECT, so the token still cannot read
-- anything back (AC21); no UPDATE; and the policy refuses any other kind, so it
-- cannot forge a curator run (AC30).

grant usage on schema brain to brain_intake;
grant insert on brain.runs to brain_intake;

drop policy if exists intake_records_gathers on brain.runs;
create policy intake_records_gathers on brain.runs for insert to brain_intake
  with check (kind = 'gather');
