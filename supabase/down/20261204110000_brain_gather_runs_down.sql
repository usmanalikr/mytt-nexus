-- The down migration for 20261204110000_brain_gather_runs.sql. Usman applies it.
--
-- brain-ingest then cannot record gather runs. Deploy the earlier brain-ingest
-- first, or every batch fails on the insert and rolls back.

drop policy if exists intake_records_gathers on brain.runs;
revoke insert on brain.runs from brain_intake;
revoke usage on schema brain from brain_intake;
