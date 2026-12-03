-- The down migration for 20261204100000_brain_q7_tools.sql. Usman applies it.
--
-- It removes the three Q7 functions, their helpers and brain.proposals, with
-- every proposal in it. The MCP tools then answer with an empty result. The
-- phase 0 down migration drops the whole brain schema, and all of this with it.

begin;
drop function if exists brain.propose_change(text, text, text, text, uuid[]);
drop function if exists brain.backlog_row(text);
drop function if exists brain.sprint(text);
drop function if exists brain.mentions(text, text);
drop function if exists brain.item_card(brain.items);
drop table if exists brain.proposals;
commit;
