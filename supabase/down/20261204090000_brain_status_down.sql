-- The down migration for 20261204090000_brain_status.sql. Usman applies it.
--
-- It removes only brain.status(). The MCP `status` tool then answers with an
-- empty result, like a refused query. The phase 0 down migration drops the
-- whole brain schema, and this function with it, so it needs nothing extra.

drop function if exists brain.status();
