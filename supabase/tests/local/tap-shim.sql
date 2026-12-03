-- A stand-in for the pgTAP functions the brain's tests use, for a machine where
-- pgTAP isn't installed (the Mac: installing it into Homebrew's Postgres was
-- refused). It prints TAP lines; "not ok" is a failure, and finish() reports
-- how many failed and whether the plan's count matched.
--
-- It is NOT pgTAP. supabase/tests/run.sh, in the cloud environment, is the
-- official run. Used only by run-local.sh in this folder.
create or replace function public._tap(pass boolean, descr text) returns text
language plpgsql as $$
declare n int := coalesce(nullif(current_setting('tap.n', true), ''), '0')::int + 1;
begin
  perform set_config('tap.n', n::text, false);
  if not coalesce(pass, false) then
    perform set_config('tap.failed', (coalesce(nullif(current_setting('tap.failed', true), ''), '0')::int + 1)::text, false);
  end if;
  return case when coalesce(pass, false) then 'ok ' else 'not ok ' end || n || ' - ' || coalesce(descr, '');
end $$;

create or replace function public.plan(int) returns text language plpgsql as $$
begin
  perform set_config('tap.n', '0', false);
  perform set_config('tap.failed', '0', false);
  perform set_config('tap.planned', $1::text, false);
  return '1..' || $1;
end $$;

create or replace function public.ok(boolean, text) returns text language sql as $$ select public._tap($1, $2) $$;

create or replace function public.is(anyelement, anyelement, text) returns text language plpgsql as $$
begin
  if $1 is not distinct from $2 then return public._tap(true, $3); end if;
  return public._tap(false, $3) || E'\n#   have: ' || coalesce($1::text, 'NULL') || E'\n#   want: ' || coalesce($2::text, 'NULL');
end $$;

create or replace function public.has_function(name, name, text[], text) returns text language sql as $$
  select public._tap(exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = $1 and p.proname = $2
      and (select coalesce(array_agg(format_type(t, null) order by o), '{}')
           from unnest(p.proargtypes) with ordinality u(t, o)) = $3), $4)
$$;

create or replace function public.has_table(name, name, text) returns text language sql as $$
  select public._tap(exists (select 1 from pg_tables where schemaname = $1 and tablename = $2), $3)
$$;

create or replace function public.throws_ok(text, char(5), text, text) returns text language plpgsql as $$
begin
  execute $1;
  return public._tap(false, $4) || E'\n#   no error was raised';
exception when others then
  if sqlstate = $2 then return public._tap(true, $4); end if;
  return public._tap(false, $4) || E'\n#   raised ' || sqlstate || ': ' || sqlerrm;
end $$;

create or replace function public.lives_ok(text, text) returns text language plpgsql as $$
begin
  execute $1;
  return public._tap(true, $2);
exception when others then
  return public._tap(false, $2) || E'\n#   raised ' || sqlstate || ': ' || sqlerrm;
end $$;

create or replace function public.finish() returns setof text language plpgsql as $$
begin
  if current_setting('tap.n', true)::int <> current_setting('tap.planned', true)::int then
    return next '# planned ' || current_setting('tap.planned', true) || ' but ran ' || current_setting('tap.n', true);
  end if;
  return next '# failed ' || coalesce(nullif(current_setting('tap.failed', true), ''), '0');
end $$;

grant execute on all functions in schema public to public;

create or replace function public.is_empty(text, text) returns text language plpgsql as $$
declare n bigint;
begin
  execute 'select count(*) from (' || $1 || ') q' into n;
  return public._tap(n = 0, $2) || case when n = 0 then '' else E'\n#   ' || n || ' row(s)' end;
end $$;

create or replace function public.isnt_empty(text, text) returns text language plpgsql as $$
declare n bigint;
begin
  execute 'select count(*) from (' || $1 || ') q' into n;
  return public._tap(n > 0, $2);
end $$;

create or replace function public.bag_eq(text, text, text) returns text language plpgsql as $$
declare extra bigint; missing bigint;
begin
  execute format('select count(*) from ((%s) except all (%s)) q', $1, $2) into extra;
  execute format('select count(*) from ((%s) except all (%s)) q', $2, $1) into missing;
  return public._tap(extra = 0 and missing = 0, $3)
    || case when extra = 0 and missing = 0 then '' else E'\n#   extra ' || extra || ', missing ' || missing end;
end $$;

grant execute on all functions in schema public to public;
