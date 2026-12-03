-- MyTT Brain — the answers behind the MCP tools sprint, backlog_row and
-- propose_change (Q7).
--
-- Usman applies this (D3), after 20261204090000_brain_status.sql; on mtb, in
-- the SQL editor. Its down migration is
-- supabase/down/20261204100000_brain_q7_tools_down.sql.
--
-- Phase 0 has no brain.links, so these tools find links by mention:
--   - a sprint's items are the published items whose source names the sprint;
--   - a backlog row's linked items are those whose source shares one of the
--     row's ClickUp ids (DEV-…).
-- A published item reaches its source only through private_item_id, so
-- brain.sprint() and brain.backlog_row() read brain_private to follow that
-- link, and are SECURITY DEFINER for it. They are therefore themselves the
-- access rule: they return published items the caller's tier allows, and
-- never a word of the private text they matched against (AC26).

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- A published item as these tools return it: what `get` would show, cut short.
create or replace function brain.item_card(i brain.items)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', i.id,
    'kind', i.kind,
    'title', i.title,
    'snippet', case when length(i.body) > 300 then left(i.body, 300) || '…' else i.body end,
    'tier', case i.tier when 1 then 'governance' when 2 then 'leads' else 'delivery' end,
    'status', i.status,
    'occurred_at', i.occurred_at);
$$;

-- Matches `name` as a whole phrase: "Sprint 8" must not match "Sprint 80".
create or replace function brain.mentions(haystack text, name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select haystack ~* (
    '(^|[^[:alnum:]])'
    -- Every character that is not a letter, digit or space is escaped, so a
    -- name like "Sprint 8 (11/24 - 12/7)" is matched literally.
    || regexp_replace(name, '([^[:alnum:][:space:]])', '\\\1', 'g')
    || '($|[^[:alnum:]])');
$$;

-- ---------------------------------------------------------------------------
-- sprint(name?)
-- ---------------------------------------------------------------------------

create or replace function brain.sprint(sprint_name text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  wanted text := nullif(btrim(sprint_name), '');
  by_kind jsonb;
begin
  if brain.caller_tier() is null then
    return null;
  end if;

  -- No name: the latest sprint the gather has seen, by its own sprint item,
  -- or failing that the newest "Sprint N (…)" a task's list names.
  if wanted is null then
    select p.title into wanted
    from brain_private.items p
    where p.kind = 'sprint' and p.title is not null
    order by p.occurred_at desc nulls last, p.created_at desc
    limit 1;
  end if;
  if wanted is null then
    select (regexp_match(p.body, 'Sprint [0-9]+ \([^)]*\)'))[1] into wanted
    from brain_private.items p
    where p.kind = 'task' and p.body ~ 'Sprint [0-9]+ \([^)]*\)'
    order by p.occurred_at desc nulls last
    limit 1;
  end if;
  if wanted is null then
    return jsonb_build_object('sprint', null, 'by_kind', '{}'::jsonb);
  end if;

  select coalesce(jsonb_object_agg(kind, cards), '{}'::jsonb) into by_kind
  from (
    select i.kind, jsonb_agg(brain.item_card(i) order by i.occurred_at desc nulls last) as cards
    from brain.items i
    join brain_private.items p on p.id = i.private_item_id
    where brain.can_read_tier(i.tier)
      and brain.mentions(coalesce(p.title, '') || ' ' || p.body, wanted)
    group by i.kind
  ) k;

  -- Blockers read as the sprint's risks and status items as its progress;
  -- the kinds are kept as they are rather than renamed, so nothing is implied
  -- that the curator did not say.
  return jsonb_build_object('sprint', wanted, 'by_kind', by_kind);
end;
$$;

comment on function brain.sprint(text) is
  'The MCP sprint tool''s answer: published items whose source names the sprint, grouped by kind, as the caller''s tier allows. NULL for a non-member (Q7, AC26).';

-- ---------------------------------------------------------------------------
-- backlog_row(ref)
-- ---------------------------------------------------------------------------

create or replace function brain.backlog_row(ref text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  row_ids uuid[];
  tickets text[];
  row_cards jsonb;
  linked_cards jsonb;
begin
  if brain.caller_tier() is null then
    return null;
  end if;

  -- The row: a stakeholder-sheet item by its sheet reference, or the private
  -- item behind a published item the caller can read.
  select array_agg(p.id) into row_ids
  from brain_private.items p
  where p.source like 'sheet.%'
    and (p.source_id = ref
         or p.id in (select i.private_item_id from brain.items i
                     where i.id::text = ref and brain.can_read_tier(i.tier)));

  if row_ids is null then
    return jsonb_build_object('row', '[]'::jsonb, 'linked', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(brain.item_card(i) order by i.tier desc, i.title), '[]'::jsonb)
    into row_cards
  from brain.items i
  where i.private_item_id = any(row_ids) and brain.can_read_tier(i.tier);

  -- The ClickUp ids the row names. They are used to find links and are not
  -- returned: they come from private text.
  select array_agg(distinct m[1]) into tickets
  from brain_private.items p,
       lateral regexp_matches(coalesce(p.title, '') || ' ' || p.body, '(DEV-[0-9]+)', 'g') m
  where p.id = any(row_ids);

  select coalesce(jsonb_agg(brain.item_card(i) order by i.occurred_at desc nulls last), '[]'::jsonb)
    into linked_cards
  from brain.items i
  join brain_private.items p on p.id = i.private_item_id
  where tickets is not null
    and not (p.id = any(row_ids))
    and brain.can_read_tier(i.tier)
    and exists (select 1 from unnest(tickets) t
                where brain.mentions(coalesce(p.title, '') || ' ' || p.body, t));

  return jsonb_build_object('row', row_cards, 'linked', linked_cards);
end;
$$;

comment on function brain.backlog_row(text) is
  'The MCP backlog_row tool''s answer: published items from a stakeholder-sheet row and those sharing its ClickUp ids, as the caller''s tier allows. NULL for a non-member (Q7, AC26).';

-- ---------------------------------------------------------------------------
-- propose_change(...) and brain.proposals
-- ---------------------------------------------------------------------------

create table if not exists brain.proposals (
  id            bigint generated always as identity primary key,
  proposed_by   uuid not null,
  target_kind   text not null check (target_kind in ('clickup_task', 'sheet_row', 'clickup_list')),
  target_ref    text not null check (length(target_ref) between 1 and 200),
  change        text not null check (length(change) between 1 and 4000),
  reason        text not null check (length(reason) between 1 and 1000),
  sources       uuid[] not null default '{}',
  status        text not null default 'pending'
                  check (status in ('pending', 'approved', 'rejected', 'applied')),
  decided_by    uuid,
  decided_at    timestamptz,
  created_at    timestamptz not null default now()
);

comment on table brain.proposals is
  'Suggested changes to ClickUp or the sheet. Phase 0 stores them and applies nothing. The author and the owner read them; the owner decides (Q7, AC27).';

alter table brain.proposals enable row level security;
alter table brain.proposals force row level security;

drop policy if exists author_proposes on brain.proposals;
create policy author_proposes on brain.proposals for insert to authenticated
  with check (proposed_by = auth.uid() and brain.caller_tier() is not null and status = 'pending');

drop policy if exists author_or_owner_reads on brain.proposals;
create policy author_or_owner_reads on brain.proposals for select to authenticated
  using (proposed_by = auth.uid() or brain.is_owner());

drop policy if exists owner_decides on brain.proposals;
create policy owner_decides on brain.proposals for update to authenticated
  using (brain.is_owner()) with check (brain.is_owner());

create or replace function brain.propose_change(
  target_kind text, target_ref text, change text, reason text, sources uuid[] default '{}')
returns jsonb
language plpgsql
volatile
security invoker
set search_path = ''
as $$
declare
  wanted int := coalesce(cardinality(array(select distinct unnest(sources))), 0);
  visible int;
  created brain.proposals;
begin
  if brain.caller_tier() is null then
    raise exception 'not a member' using errcode = '42501';
  end if;

  -- Run as the caller, so an item above their tier is as invisible here as
  -- one that does not exist, and the two are refused alike.
  select count(*) into visible from brain.items i where i.id = any(sources);
  if visible <> wanted then
    raise exception 'a source could not be found' using errcode = '22023';
  end if;

  insert into brain.proposals (proposed_by, target_kind, target_ref, change, reason, sources)
  values (auth.uid(), target_kind, target_ref, change, reason, coalesce(sources, '{}'))
  returning * into created;

  return jsonb_build_object('id', created.id, 'status', created.status, 'created_at', created.created_at);
end;
$$;

comment on function brain.propose_change(text, text, text, text, uuid[]) is
  'The MCP propose_change tool''s answer: stores a pending proposal as the caller. Nothing is applied (Q7, AC27).';

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function brain.item_card(brain.items) from public;
revoke all on function brain.mentions(text, text) from public;
revoke all on function brain.sprint(text) from public;
revoke all on function brain.backlog_row(text) from public;
revoke all on function brain.propose_change(text, text, text, text, uuid[]) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant select, insert on brain.proposals to authenticated';
    execute 'grant update (status, decided_by, decided_at) on brain.proposals to authenticated';
    execute 'grant execute on function brain.sprint(text) to authenticated';
    execute 'grant execute on function brain.backlog_row(text) to authenticated';
    execute 'grant execute on function brain.propose_change(text, text, text, text, uuid[]) to authenticated';
  end if;
end
$$;
