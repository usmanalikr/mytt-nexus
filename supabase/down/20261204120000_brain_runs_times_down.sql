-- The down migration for 20261204120000_brain_runs_times.sql. Usman applies it.
-- It drops the constraint only; corrected start times stay corrected.

alter table brain.runs drop constraint if exists brain_runs_finish_after_start;
