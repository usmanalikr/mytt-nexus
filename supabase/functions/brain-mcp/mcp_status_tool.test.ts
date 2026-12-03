// AC25 — the `status` tool (Q6).
//
// What each caller may see is decided by brain.status() in the database, and
// supabase/tests/04_brain_status_visibility.sql proves that (AC24). These tests
// pin down the other half: the tool passes the database's answer through
// untouched, treats a caller with no membership row like every other tool
// does, and logs the call without content.
//
// It fails until the status tool exists.

import { assertEquals } from "../_shared/testing.ts";
import { handleRpc, type McpDeps, TOOLS } from "./index.ts";

const MEMBER = "00000000-0000-0000-0000-000000000003";
const STRANGER = "00000000-0000-0000-0000-000000000009";

// The shape brain.status() gives a tier-3 member: health only.
const MEMBER_STATUS = {
  curator: { started_at: "2026-12-04T10:20:00Z", finished_at: "2026-12-04T10:20:09Z", status: "ok", stalled: false },
  gather: null,
  queue: { waiting: 4 },
  freshness: { sources: 6, stale_over_24h: 1, newest_gather: "2026-12-04T09:00:00Z" },
};

function deps(userId: string, answer: Record<string, unknown> | null = MEMBER_STATUS) {
  const log: Record<string, unknown>[] = [];
  let statusCalls = 0;
  const d: McpDeps = {
    userId,
    tierOf: (uid) => Promise.resolve(uid === MEMBER ? 3 : null),
    query: () => Promise.resolve([]),
    status: () => {
      statusCalls++;
      return Promise.resolve(answer);
    },
    rpc: () => Promise.resolve(null),
    logAccess: (row) => {
      log.push(row);
      return Promise.resolve();
    },
    usesServiceKey: false,
  };
  return { deps: d, log, statusCalls: () => statusCalls };
}

function call(d: McpDeps) {
  return handleRpc({ id: 1, method: "tools/call", params: { name: "status", arguments: {} } }, d);
}

function payload(reply: Record<string, unknown>) {
  const result = reply.result as { content: { text: string }[] };
  return JSON.parse(result.content[0].text);
}

Deno.test("mcp_status_tool: the tool is listed", () => {
  const tool = TOOLS.find((t) => t.name === "status");
  assertEquals(tool?.name, "status");
  assertEquals(tool?.inputSchema.type, "object");
});

Deno.test("mcp_status_tool: the database's answer is passed through untouched", async () => {
  const { deps: d } = deps(MEMBER);
  assertEquals(payload(await call(d)), { status: MEMBER_STATUS });
});

Deno.test("mcp_status_tool: a caller with no membership row gets the same empty answer as any tool", async () => {
  const { deps: d, statusCalls } = deps(STRANGER);
  const reply = payload(await call(d));

  assertEquals(reply, { items: [] });
  // Nothing about the brain is asked for on their behalf.
  assertEquals(statusCalls(), 0);
});

Deno.test("mcp_status_tool: a NULL from the database reads as empty, not as an error", async () => {
  // brain.status() returns NULL for a non-member. If a membership row vanished
  // between the two calls, the caller must still learn nothing.
  const { deps: d } = deps(MEMBER, null);
  assertEquals(payload(await call(d)), { items: [] });
});

Deno.test("mcp_status_tool: the call is logged without content", async () => {
  const { deps: d, log } = deps(MEMBER);
  await call(d);

  assertEquals(log.length, 1);
  assertEquals(log[0], { user_id: MEMBER, tool: "status", row_count: 1, query_sha256: null });
});
