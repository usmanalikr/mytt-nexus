-- MyTT Brain — brain.status(), the answer behind the MCP `status` tool (Q6).
--
-- Usman applies this (D3), after 20261125090000_brain_phase0.sql. On mtb that
-- means the SQL editor, as for the first migration. Its down migration is
-- supabase/down/20261204090000_brain_status_down.sql.
--
-- Why SECURITY DEFINER. A member cannot read brain.runs, brain_private.sources
-- or the queue, and brain_private is not exposed through the API at all. So
-- the function reads them with its owner's rights, and is itself the access
-- rule: it decides what each caller sees, and AC24 tests exactly that.
--
--   - no membership row (and anon): NULL, the same nothing as everywhere else;
--   - a member: health only — the latest run of each kind and whether it has
--     stalled, the queue depth, and the sources' freshness as counts;
--   - the owner: that, plus the last five runs with their errors, the open
--     flag count, every source's watermark and the database size.
--
-- Run errors, flag counts and source names stay with the owner: a source name
-- can say which private chat is gathered, and an error can quote what failed.
-- Whether publishing is on is not here at all. It is an Edge Function secret
-- (CURATOR_PUBLISH_ENABLED), which the database cannot read.

create or replace function brain.status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  caller_tier smallint := brain.caller_tier();
  -- A run left open this long died part-way; nothing else would say so (D8).
  stalled_after constant interval := interval '1 hour';
  -- How old a source's last gather may be before it counts as stale.
  stale_after constant interval := interval '24 hours';
  waiting bigint;
  health jsonb;
begin
  if caller_tier is null then
    return null;
  end if;

  -- The queue is absent on a local test cluster, which has no pgmq.
  begin
    select m.queue_length into waiting from pgmq.metrics('brain_curation') m;
  exception when others then
    waiting := null;
  end;

  select jsonb_build_object(
    'curator', (
      select jsonb_build_object(
        'started_at', r.started_at,
        'finished_at', r.finished_at,
        'status', r.status,
        'stalled', r.status = 'running' and r.started_at < now() - stalled_after)
      from brain.runs r where r.kind = 'curate'
      order by r.started_at desc limit 1),
    'gather', (
      select jsonb_build_object(
        'started_at', r.started_at,
        'finished_at', r.finished_at,
        'status', r.status,
        'stalled', r.status = 'running' and r.started_at < now() - stalled_after)
      from brain.runs r where r.kind = 'gather'
      order by r.started_at desc limit 1),
    'queue', jsonb_build_object('waiting', waiting),
    'freshness', (
      select jsonb_build_object(
        'sources', count(*),
        'stale_over_24h', count(*) filter (
          where s.last_run_at is null or s.last_run_at < now() - stale_after),
        'newest_gather', max(s.last_run_at))
      from brain_private.sources s))
  into health;

  if not brain.is_owner() then
    return health;
  end if;

  return health || jsonb_build_object(
    'runs', coalesce((
      select jsonb_agg(to_jsonb(r) order by r.started_at desc)
      from (select * from brain.runs order by started_at desc limit 5) r), '[]'::jsonb),
    'open_flags', (select count(*) from brain.flags f where f.resolved_at is null),
    'sources', coalesce((
      select jsonb_agg(jsonb_build_object(
          'source', s.source, 'watermark', s.watermark, 'last_run_at', s.last_run_at)
        order by s.source)
      from brain_private.sources s), '[]'::jsonb),
    'database_mb', round(pg_database_size(current_database()) / 1048576.0));
end;
$$;

comment on function brain.status() is
  'The MCP status tool''s answer. Members get health only; the owner gets the detail; a non-member gets NULL (Q6, AC24).';

revoke all on function brain.status() from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function brain.status() from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function brain.status() to authenticated';
  end if;
end
$$;
